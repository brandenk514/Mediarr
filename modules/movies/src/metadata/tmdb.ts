import { z } from 'zod';
import {
  createTmdbTransport,
  TmdbError,
  type TmdbFetch,
  type TmdbTransport,
} from '@mediarr/tmdb';
import type { MovieMetadata, MovieMetadataSearchHit } from '@mediarr/shared';
import { MovieMetadataError, type MovieMetadataProvider } from './types.js';

export type { TmdbFetch, TmdbFetchResponse } from '@mediarr/tmdb';

/**
 * TMDB (themoviedb.org) metadata client — the movie metadata provider
 * (issue #34). Mirrors the TV module's client (issue #23) on the shared
 * @mediarr/tmdb transport (issue #340): the transport owns the URL builder,
 * v3/v4 credentials, timeout, throttle, bounded cache and static error
 * codes; this module keeps the movie response schemas and the domain
 * mapping, aimed at /search/movie and /movie/{id}.
 *
 * The server builds one transport per process and injects it, so every TMDB
 * caller — TV, movies, the Discover module — shares a single throttle and
 * cache.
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
      title: z.string(),
      overview: nullableString,
      poster_path: nullableString,
      release_date: nullableString,
    }),
  ),
});

const movieResponseSchema = z.object({
  id: z.number(),
  title: z.string(),
  overview: nullableString,
  poster_path: nullableString,
  backdrop_path: nullableString,
  release_date: nullableString,
  runtime: z.number().nullish(),
  genres: z.array(z.object({ name: z.string() })).nullish(),
  belongs_to_collection: z.object({ id: z.number(), name: z.string() }).nullish(),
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

export function createTmdbMovieClient(options: TmdbClientOptions): MovieMetadataProvider {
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
        throw new MovieMetadataError(error.reason);
      }
      // Anything else — e.g. the transport's segment guard — propagates
      // untouched.
      throw error;
    }
  }

  return {
    async searchMovies(query: string): Promise<MovieMetadataSearchHit[]> {
      const body = await request(['search', 'movie'], searchResponseSchema, { query, page: 1 });
      return body.results.slice(0, SEARCH_PAGE_SIZE).map((hit) => ({
        tmdbId: hit.id,
        title: hit.title,
        overview: hit.overview,
        posterUrl: toImageUrl(hit.poster_path),
        releaseDate: hit.release_date,
      }));
    },

    async getMovie(tmdbId: number): Promise<MovieMetadata | null> {
      const body = await request(['movie', toPathId(tmdbId, 'movie id')], movieResponseSchema);
      return {
        tmdbId: body.id,
        title: body.title,
        overview: body.overview,
        posterUrl: toImageUrl(body.poster_path),
        backdropUrl: toImageUrl(body.backdrop_path),
        // The bare path (#586): what the refresh stores, so the serving
        // layer can build tile- and featured-size URLs from it.
        backdropPath: body.backdrop_path,
        releaseDate: body.release_date,
        runtimeMinutes: body.runtime ?? null,
        genres: (body.genres ?? []).map((genre) => genre.name),
        collection:
          body.belongs_to_collection === null || body.belongs_to_collection === undefined
            ? null
            : {
                tmdbId: body.belongs_to_collection.id,
                name: body.belongs_to_collection.name,
              },
      };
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