import { z } from 'zod';

/**
 * TMDB (themoviedb.org) transport — the shared HTTP client behind the TV and
 * movies metadata providers and the Discover module's TMDB routes (M20,
 * issue #340). Extracted from modules/tv and modules/movies, which carried
 * the same wire core twice; those modules keep their provider interfaces,
 * response schemas and domain mapping on top of this transport.
 *
 * Conventions follow the media-server clients in apps/server: an injectable
 * fetch implementation, a request timeout, and failures mapped to static
 * reason codes so upstream bodies, URLs and the API key never reach logs or
 * HTTP responses.
 *
 * One transport per process: the server builds it from TMDB_API_KEY and
 * every caller shares its throttle and cache, so the key's quota is spent
 * once — the same posture as the anonymous MusicBrainz/OpenLibrary clients.
 */

const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const TMDB_API_VERSION_PATH = new URL(TMDB_BASE_URL).pathname; // '/3'
const DEFAULT_TIMEOUT_MS = 10_000;
/** Comfortably under TMDB's published limits; keeps bursts polite. */
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 250;
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
/**
 * Lookups allowed to wait for a throttle slot: enough for a few people who
 * open Discover at once, with up to seven lookups waiting for each. A row that
 * needs a second page asks for it after the first, so that adds time but no
 * more waiting at once. At the default interval the last one starts within
 * ~5 s, inside DEFAULT_TIMEOUT_MS; any more are refused as rate_limited rather
 * than left hanging.
 */
const MAX_QUEUED_REQUESTS = 20;
/**
 * Cache entries kept at once. Paging through browse results must not grow
 * the cache without limit (#340): expired entries are swept first, then the
 * oldest still-fresh entry makes room for a new one.
 */
const DEFAULT_MAX_CACHE_ENTRIES = 500;

export type TmdbErrorReason =
  | 'unauthorized'
  | 'not_found'
  | 'rate_limited'
  | 'upstream'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response';

export class TmdbError extends Error {
  readonly reason: TmdbErrorReason;

  constructor(reason: TmdbErrorReason) {
    super(`tmdb request failure: ${reason}`);
    this.name = 'TmdbError';
    this.reason = reason;
  }
}

export interface TmdbFetchResponse {
  status: number;
  json(): Promise<unknown>;
}

export type TmdbFetch = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<TmdbFetchResponse>;

export interface TmdbTransportOptions {
  /** v3 API key or v4 read token — the JWT shape selects the bearer path. */
  apiKey: string;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: TmdbFetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
}

export interface TmdbTransport {
  /**
   * GETs one TMDB v3 endpoint and resolves with its body validated against
   * `schema`. The cache and the in-flight map hold the unparsed body, so
   * callers that read one URL with different schemas each get their own
   * fields. Failures throw TmdbError with a static reason code; a
   * malformed numeric path segment throws TypeError before any request
   * leaves.
   */
  getJson<T>(
    pathSegments: ReadonlyArray<string | number>,
    schema: z.ZodType<T>,
    query?: Record<string, string | number>,
  ): Promise<T>;
}

export interface SharedTmdbTransport extends TmdbTransport {
  /**
   * The same throttle and cache for background jobs, where nobody waits for
   * the answer. A lookup takes its turn however long the queue is, instead of
   * being refused: a refresh would count that as a failed title and skip it.
   * It takes no place from the lookups of users either. Jobs must send their
   * lookups one after the other, because nothing limits them here.
   */
  background: TmdbTransport;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Guards numeric path segments at the client boundary: callers validate with
 * zod, but the transport must not trust them — a non-integer here would
 * corrupt the request URL's structure.
 */
function toPathSegment(segment: string | number): string {
  if (
    typeof segment === 'number' &&
    (!Number.isInteger(segment) || segment < 0 || segment > 2_147_483_647)
  ) {
    throw new TypeError('TMDB request rejected: invalid path segment');
  }
  return String(segment);
}

/**
 * Builds request URLs against the fixed TMDB host. Path segments are fixed
 * strings or guard-validated integers; all user input goes through
 * searchParams, where the URL API encodes it — the host and scheme can
 * never be influenced by callers. The credential parameter is appended
 * last, after the caller's own query entries.
 */
function buildTmdbUrl(
  pathSegments: ReadonlyArray<string | number>,
  query: Record<string, string | number>,
  authQuery: Record<string, string>,
): string {
  const url = new URL(TMDB_BASE_URL);
  url.pathname = `${TMDB_API_VERSION_PATH}/${pathSegments.map(toPathSegment).join('/')}`;
  for (const [key, value] of Object.entries({ ...query, ...authQuery })) {
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

interface CacheEntry {
  expiresAt: number;
  value: unknown;
}

/** Maps a thrown fetch error to a static reason code (mirrors clients.ts). */
function classifyFetchError(error: unknown): 'timeout' | 'unreachable' {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return 'timeout';
  }
  return 'unreachable';
}

export function createTmdbTransport(options: TmdbTransportOptions): SharedTmdbTransport {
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
  const maxCacheEntries = options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;

  const cache = new Map<string, CacheEntry>();
  // -Infinity so the first request is never throttled.
  let lastRequestAt = Number.NEGATIVE_INFINITY;
  // Serialize slot reservations so parallel calls cannot read the same
  // lastRequestAt and fire together (#299).
  let throttleTail: Promise<void> = Promise.resolve();
  let queuedRequests = 0;
  // Requests under way, by URL, so identical parallel calls share one slot.
  const inFlight = new Map<string, Promise<unknown>>();

  function shareInFlight(url: string, load: () => Promise<unknown>): Promise<unknown> {
    const pending = inFlight.get(url);
    if (pending) return pending;
    const started = load().finally(() => {
      inFlight.delete(url);
    });
    inFlight.set(url, started);
    return started;
  }

  async function waitForThrottleSlot(background: boolean): Promise<void> {
    if (!background) {
      if (queuedRequests >= MAX_QUEUED_REQUESTS) {
        throw new TmdbError('rate_limited');
      }
      queuedRequests += 1;
    }
    const previous = throttleTail;
    let release: (() => void) | undefined;
    throttleTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const waitMs = lastRequestAt + minIntervalMs - now();
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      lastRequestAt = now();
    } finally {
      if (!background) queuedRequests -= 1;
      release?.();
    }
  }

  async function throttledFetch(url: string, background: boolean): Promise<TmdbFetchResponse> {
    await waitForThrottleSlot(background);
    try {
      return await fetchImpl(url, {
        headers: { accept: 'application/json', ...authHeader },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new TmdbError(classifyFetchError(error));
    }
  }

  /**
   * Makes room for one more cache entry: expired entries go first (they are
   * dead weight), then the oldest still-fresh one — Map iteration order is
   * insertion order, and a refetched key keeps its original position.
   */
  function evictForRoom(): void {
    const timestamp = now();
    for (const [key, entry] of cache) {
      if (entry.expiresAt <= timestamp) {
        cache.delete(key);
      }
    }
    if (cache.size >= maxCacheEntries) {
      const oldest = cache.keys().next();
      if (!oldest.done) {
        cache.delete(oldest.value);
      }
    }
  }

  function setCached(url: string, value: unknown): void {
    if (!cache.has(url) && cache.size >= maxCacheEntries) {
      evictForRoom();
    }
    cache.set(url, { expiresAt: now() + cacheTtlMs, value });
  }

  async function fetchBody(url: string, background: boolean): Promise<unknown> {
    const response = await throttledFetch(url, background);

    if (response.status === 404) {
      throw new TmdbError('not_found');
    }
    if (response.status === 401) {
      throw new TmdbError('unauthorized');
    }
    if (response.status === 429) {
      throw new TmdbError('rate_limited');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new TmdbError('upstream');
    }

    try {
      return await response.json();
    } catch {
      throw new TmdbError('invalid_response');
    }
  }

  function parseBody<T>(body: unknown, schema: z.ZodType<T>): T {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new TmdbError('invalid_response');
    }
    return parsed.data;
  }

  async function lookUp<T>(
    background: boolean,
    pathSegments: ReadonlyArray<string | number>,
    schema: z.ZodType<T>,
    query: Record<string, string | number>,
  ): Promise<T> {
    const url = buildTmdbUrl(pathSegments, query, authQuery);
    const cached = cache.get(url);
    const timestamp = now();
    if (cached && cached.expiresAt > timestamp) {
      return parseBody(cached.value, schema);
    }
    const body = await shareInFlight(url, () => fetchBody(url, background));
    const value = parseBody(body, schema);
    // Only a body that parsed is cached, so a malformed one is fetched again.
    setCached(url, body);
    return value;
  }

  return {
    getJson: (path, schema, query = {}) => lookUp(false, path, schema, query),
    background: { getJson: (path, schema, query = {}) => lookUp(true, path, schema, query) },
  };
}