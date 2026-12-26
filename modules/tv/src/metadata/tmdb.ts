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
import { TvMetadataError, type TvMetadataProvider } from './types.js';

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

export function createTmdbClient(options: TmdbClientOptions): TvMetadataProvider {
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

    async getSeries(tmdbId: number): Promise<TvMetadataSeries | null> {
      const body = await request(['tv', toPathId(tmdbId, 'series id')], seriesResponseSchema);
      return {
        tmdbId: body.id,
        title: body.name,
        overview: body.overview,
        posterUrl: toImageUrl(body.poster_path),
        backdropUrl: toImageUrl(body.backdrop_path),
        // The bare path (#586): what the refresh stores, so the serving
        // layer can build tile- and featured-size URLs from it.
        backdropPath: body.backdrop_path,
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