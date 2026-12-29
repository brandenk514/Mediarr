import { z } from 'zod';
import {
  createTmdbTransport,
  TmdbError,
  type TmdbFetch,
  type TmdbTransport,
} from '@mediarr/tmdb';
import type {
  TvMetadataEpisode,
  TvMetadataSearchHit,
  TvMetadataSeries,
} from '@mediarr/shared';
import { TvMetadataError, type TvIdentifyProvider, type TvSeriesMatch } from './types.js';

export type { TmdbFetch, TmdbFetchResponse } from '@mediarr/tmdb';

/**
 * TMDB (themoviedb.org) metadata client — the TV metadata provider (issue
 * #23). Decision: TMDB-only for now; TVDB can be added behind
 * TvMetadataProvider later if lookups start missing.
 *
 * The wire core lives in @mediarr/tmdb (issue #340): the shared transport
 * owns the URL builder, v3/v4 credentials, timeout, throttle, bounded cache
 * and static error codes. This module keeps the TV response schemas and the
 * domain mapping, and translates transport failures into TvMetadataError.
 * The server builds one transport per process and injects it, so every TMDB
 * caller shares a single throttle and cache.
 *
 * Rate limiting + caching: every upstream call goes through the transport's
 * minimum-interval throttle and TTL cache, so repeated UI lookups don't
 * burn quota.
 */

const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w500';
const SEARCH_PAGE_SIZE = 20;

export interface TmdbClientOptions {
  /** v3 API key or v4 read token; required unless a transport is injected. */
  apiKey?: string;
  /**
   * Shared transport from @mediarr/tmdb — one per process, so every caller
   * shares one throttle and cache (issue #340).
   */
  transport?: TmdbTransport;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: TmdbFetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  cacheTtlMs?: number;
}

// Upstream response shapes. TMDB mixes null and "" for unknown values, so
// string fields accept both and normalize to null via toNullable().
const nullableString = z.string().nullish().transform((v) => toNullable(v));

const searchResponseSchema = z.object({
  results: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      overview: nullableString,
      poster_path: nullableString,
      first_air_date: nullableString,
    }),
  ),
});

const seriesMatchSchema = z.object({
  id: z.number(),
  name: z.string(),
  original_name: nullableString,
  first_air_date: nullableString,
  origin_country: z.array(z.string()).nullish(),
});
const matchResponseSchema = z.object({ results: z.array(seriesMatchSchema) });
// An id that TMDB does not know answers 200 with empty lists. An episode's id
// is in another list, which says nothing about the folder it was read from.
const findResponseSchema = z.object({ tv_results: z.array(seriesMatchSchema).nullish() });

function toSeriesMatch(hit: z.infer<typeof seriesMatchSchema>): TvSeriesMatch {
  return {
    tmdbId: hit.id,
    title: hit.name,
    originalTitle: hit.original_name,
    firstAiredAt: hit.first_air_date,
    originCountries: hit.origin_country ?? [],
  };
}

const seriesResponseSchema = z.object({
  id: z.number(),
  name: z.string(),
  overview: nullableString,
  poster_path: nullableString,
  backdrop_path: nullableString,
  first_air_date: nullableString,
  status: nullableString,
  networks: z.array(z.object({ name: z.string() })).nullish(),
  seasons: z
    .array(z.object({ season_number: z.number(), episode_count: z.number() }))
    .nullish(),
  // The appended images (#586 review): asked for with
  // append_to_response=images&include_image_language=null, so the
  // language-null entries are the textless backdrops.
  images: z
    .object({
      backdrops: z
        .array(
          z.object({
            file_path: nullableString,
            iso_639_1: nullableString,
            vote_count: z.number().nullish(),
            vote_average: z.number().nullish(),
          }),
        )
        .nullish(),
    })
    .nullish(),
});

const seasonResponseSchema = z.object({
  episodes: z.array(
    z.object({
      episode_number: z.number(),
      name: nullableString,
      overview: nullableString,
      air_date: nullableString,
      still_path: nullableString,
    }),
  ),
});

function toNullable(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function toImageUrl(path: string | null): string | null {
  return path === null ? null : `${TMDB_IMAGE_BASE_URL}${path}`;
}

/**
 * The textless backdrop wins (#586 review): `backdrop_path` is TMDB's
 * default and can carry the title drawn into the picture. The
 * language-null images — what include_image_language=null returns — carry
 * no text, so the best-voted one stands in: vote_count first, then
 * vote_average, then the path, so the pick is deterministic.
 */
function pickTextlessBackdrop(
  images: z.infer<typeof seriesResponseSchema>['images'],
): string | null {
  let best: { filePath: string; voteCount: number; voteAverage: number } | null = null;
  for (const backdrop of images?.backdrops ?? []) {
    if (backdrop.iso_639_1 !== null || backdrop.file_path === null) continue;
    const voteCount = backdrop.vote_count ?? 0;
    const voteAverage = backdrop.vote_average ?? 0;
    const better =
      best === null ||
      voteCount > best.voteCount ||
      (voteCount === best.voteCount &&
        (voteAverage > best.voteAverage ||
          (voteAverage === best.voteAverage && backdrop.file_path < best.filePath)));
    if (better) {
      best = { filePath: backdrop.file_path, voteCount, voteAverage };
    }
  }
  return best?.filePath ?? null;
}

/**
 * Guards numeric path segments at the client boundary: the route layer
 * validates with zod, but the provider must not trust callers — a
 * non-integer here would corrupt the request URL's structure.
 */
function toPathId(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 2_147_483_647) {
    throw new TypeError(`TMDB request rejected: invalid ${name}`);
  }
  return value;
}

export function createTmdbClient(options: TmdbClientOptions): TvIdentifyProvider {
  const transport = resolveTransport(options);

  async function request<T>(
    pathSegments: ReadonlyArray<string | number>,
    schema: z.ZodType<T>,
    query: Record<string, string | number> = {},
  ): Promise<T> {
    try {
      return await transport.getJson(pathSegments, schema, query);
    } catch (error) {
      if (error instanceof TmdbError) {
        throw new TvMetadataError(error.reason);
      }
      // Anything else — e.g. the transport's segment guard — propagates
      // untouched.
      throw error;
    }
  }

  return {
    async searchSeries(query: string): Promise<TvMetadataSearchHit[]> {
      const body = await request(['search', 'tv'], searchResponseSchema, { query, page: 1 });
      return body.results.slice(0, SEARCH_PAGE_SIZE).map((hit) => ({
        tmdbId: hit.id,
        title: hit.name,
        overview: hit.overview,
        posterUrl: toImageUrl(hit.poster_path),
        firstAiredAt: hit.first_air_date,
      }));
    },

    async findSeriesByName(title: string, year: number | null): Promise<TvSeriesMatch[]> {
      const body = await request(['search', 'tv'], matchResponseSchema, {
        query: title,
        page: 1,
        ...(year === null ? {} : { first_air_date_year: year }),
      });
      return body.results.map(toSeriesMatch);
    },

    async findSeriesByExternalId(
      source: 'imdb' | 'tvdb',
      id: string,
    ): Promise<TvSeriesMatch | null> {
      const body = await request(['find', id], findResponseSchema, {
        external_source: `${source}_id`,
      });
      const [hit] = body.tv_results ?? [];
      return hit === undefined ? null : toSeriesMatch(hit);
    },

    async getSeries(tmdbId: number): Promise<TvMetadataSeries | null> {
      // The images ride the same request (#586 review):
      // append_to_response=images with include_image_language=null returns
      // the language-null backdrops — the ones without the title drawn on
      // them.
      const body = await request(['tv', toPathId(tmdbId, 'series id')], seriesResponseSchema, {
        append_to_response: 'images',
        include_image_language: 'null',
      });
      // The textless backdrop wins; the plain default is the fallback.
      const backdropPath = pickTextlessBackdrop(body.images) ?? body.backdrop_path;
      return {
        tmdbId: body.id,
        title: body.name,
        overview: body.overview,
        posterUrl: toImageUrl(body.poster_path),
        backdropUrl: toImageUrl(backdropPath),
        // The bare path (#586): what the refresh stores, so the serving
        // layer can build tile- and featured-size URLs from it.
        backdropPath,
        firstAiredAt: body.first_air_date,
        status: body.status,
        network: body.networks?.[0]?.name ?? null,
        seasons: (body.seasons ?? []).map((season) => ({
          seasonNumber: season.season_number,
          episodeCount: season.episode_count,
        })),
      };
    },

    async getSeasonEpisodes(tmdbId: number, seasonNumber: number): Promise<TvMetadataEpisode[]> {
      const body = await request(
        ['tv', toPathId(tmdbId, 'series id'), 'season', toPathId(seasonNumber, 'season number')],
        seasonResponseSchema,
      );
      return body.episodes.map((episode) => ({
        seasonNumber,
        episodeNumber: episode.episode_number,
        title: episode.name,
        overview: episode.overview,
        airDate: episode.air_date,
        stillUrl: toImageUrl(episode.still_path),
      }));
    },
  };
}

/**
 * Uses the injected shared transport when one is given; otherwise builds a
 * standalone transport from the API key (tests and standalone use).
 */
function resolveTransport(options: TmdbClientOptions): TmdbTransport {
  if (options.transport !== undefined) {
    return options.transport;
  }
  if (options.apiKey === undefined) {
    throw new Error('TMDB client requires an apiKey or an injected transport');
  }
  return createTmdbTransport({
    apiKey: options.apiKey,
    fetchImpl: options.fetchImpl,
    now: options.now,
    sleep: options.sleep,
    timeoutMs: options.timeoutMs,
    minRequestIntervalMs: options.minRequestIntervalMs,
    cacheTtlMs: options.cacheTtlMs,
  });
}