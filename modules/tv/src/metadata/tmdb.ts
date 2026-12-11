import { z } from 'zod';
import type {
  TvMetadataEpisode,
  TvMetadataSearchHit,
  TvMetadataSeries,
} from '@mediarr/shared';
import { TvMetadataError, type TvMetadataProvider } from './types.js';

/**
 * TMDB (themoviedb.org) metadata client — the TV metadata provider (issue
 * #23). Decision: TMDB-only for now; TVDB can be added behind
 * TvMetadataProvider later if lookups start missing.
 *
 * Conventions follow the media-server clients in apps/server: an injectable
 * fetch implementation, a request timeout, and failures mapped to static
 * reason codes so upstream bodies, URLs and the API key never reach logs or
 * HTTP responses.
 *
 * Rate limiting + caching: every upstream call goes through a minimum-interval
 * throttle (conservative by default) and successful responses are cached with
 * a TTL, so repeated UI lookups don't burn quota.
 */

const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w500';
const DEFAULT_TIMEOUT_MS = 10_000;
/** Comfortably under TMDB's published limits; keeps bursts polite. */
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 250;
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
const SEARCH_PAGE_SIZE = 20;

export interface TmdbClientOptions {
  apiKey: string;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: TmdbFetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  cacheTtlMs?: number;
}

export interface TmdbFetchResponse {
  status: number;
  json(): Promise<unknown>;
}

export type TmdbFetch = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<TmdbFetchResponse>;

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

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

/**
 * Builds request URLs against the fixed TMDB host. Path segments are fixed
 * strings or guard-validated integers; all user input goes through
 * searchParams, where the URL API encodes it — the host and scheme can
 * never be influenced by callers.
 */
const TMDB_API_VERSION_PATH = new URL(TMDB_BASE_URL).pathname; // '/3'

function buildTmdbUrl(
  pathSegments: ReadonlyArray<string | number>,
  query: Record<string, string | number> = {},
): string {
  const url = new URL(TMDB_BASE_URL);
  url.pathname = `${TMDB_API_VERSION_PATH}/${pathSegments.map(String).join('/')}`;
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

interface CacheEntry {
  expiresAt: number;
  value: unknown;
}

export function createTmdbClient(options: TmdbClientOptions): TvMetadataProvider {
  const fetchImpl: TmdbFetch = options.fetchImpl ?? globalThis.fetch;
  // TMDB accepts two credential shapes: v3 API keys travel as the api_key
  // query parameter; v4 read tokens are JWTs and travel as bearer tokens.
  const useBearer = /^ey[^.]+\.[^.]+\.[^.]+$/.test(options.apiKey);
  const authQuery: Record<string, string> = useBearer ? {} : { api_key: options.apiKey };
  const authHeader: Record<string, string> = useBearer
    ? { authorization: `Bearer ${options.apiKey}` }
    : {};
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const minIntervalMs = options.minRequestIntervalMs ?? DEFAULT_MIN_REQUEST_INTERVAL_MS;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;

  const cache = new Map<string, CacheEntry>();
  // -Infinity so the first request is never throttled.
  let lastRequestAt = Number.NEGATIVE_INFINITY;

  async function request<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const cached = cache.get(path);
    const timestamp = now();
    if (cached && cached.expiresAt > timestamp) {
      return cached.value as T;
    }

    // Throttle: never issue requests closer together than minIntervalMs.
    const waitMs = lastRequestAt + minIntervalMs - timestamp;
    if (waitMs > 0) {
      await sleep(waitMs);
    }

    let response: TmdbFetchResponse;
    try {
      response = await fetchImpl(path, {
        headers: { accept: 'application/json', ...authHeader },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new TvMetadataError(classifyFetchError(error));
    }
    lastRequestAt = now();

    if (response.status === 404) {
      throw new TvMetadataError('not_found');
    }
    if (response.status === 401) {
      throw new TvMetadataError('unauthorized');
    }
    if (response.status === 429) {
      throw new TvMetadataError('rate_limited');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new TvMetadataError('upstream');
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new TvMetadataError('invalid_response');
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new TvMetadataError('invalid_response');
    }

    cache.set(path, { expiresAt: now() + cacheTtlMs, value: parsed.data });
    return parsed.data;
  }

  return {
    async searchSeries(query: string): Promise<TvMetadataSearchHit[]> {
      const url = buildTmdbUrl(['search', 'tv'], { query, page: 1, ...authQuery });
      const body = await request(url, searchResponseSchema);
      return body.results.slice(0, SEARCH_PAGE_SIZE).map((hit) => ({
        tmdbId: hit.id,
        title: hit.name,
        overview: hit.overview,
        posterUrl: toImageUrl(hit.poster_path),
        firstAiredAt: hit.first_air_date,
      }));
    },

    async getSeries(tmdbId: number): Promise<TvMetadataSeries | null> {
      const url = buildTmdbUrl(['tv', toPathId(tmdbId, 'series id')], authQuery);
      const body = await request(url, seriesResponseSchema);
      return {
        tmdbId: body.id,
        title: body.name,
        overview: body.overview,
        posterUrl: toImageUrl(body.poster_path),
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
      const url = buildTmdbUrl(
        ['tv', toPathId(tmdbId, 'series id'), 'season', toPathId(seasonNumber, 'season number')],
        authQuery,
      );
      const body = await request(url, seasonResponseSchema);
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

/** Maps a thrown fetch error to a static reason code (mirrors clients.ts). */
export function classifyFetchError(error: unknown): 'timeout' | 'unreachable' {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return 'timeout';
  }
  return 'unreachable';
}