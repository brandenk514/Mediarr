import { z } from 'zod';
import { createProviderLookups } from '@mediarr/module-api';
import {
  AUDIOBOOK_METADATA_REGION,
  type AudiobookAuthorMetadata,
  type AudiobookAuthorSearchHit,
  type AudiobookBookMetadata,
  type AudiobookChapterMetadata,
  type AudiobookMetadataCredit,
  type AudiobookMetadataRegion,
  type AudiobookMetadataSearchHit,
  type AudiobookMetadataSeries,
} from '@mediarr/shared';
import { dedupeNames } from '../reading/metadata.js';
import { sanitizeAudiobookDescription } from '../sanitize.js';
import { parseSeriesPosition } from './series-position.js';
import { AudiobookMetadataError, type AudiobookMetadataProvider } from './types.js';

/**
 * The Audnexus metadata client (M24, issue #407) — the audiobooks online
 * provider, and its only source: Audnexus (api.audnex.us) answers the
 * search that finds the ASIN as well as the book, author and chapter data
 * by ASIN. Its search runs over Audible's catalog on its side; this client
 * never calls Audible itself, so search stops together with the rest when
 * Audnexus stops. Mirrors the books module's OpenLibrary client (#43): the
 * same wire core, throttle, TTL cache and static error codes, aimed at
 * Audnexus's endpoints.
 *
 * Audnexus specifics (the API reference at audnex.us, live-verified
 * 2027-01-01):
 * - No API key. One request per second keeps comfortably under the
 *   100-requests-a-minute limit the issue notes for the service; the
 *   default throttle implements that for every upstream call, and the
 *   #299 fix spaces parallel calls the same way.
 * - The book search (`/books/search`) answers with up to ten FULL book
 *   records for the query text — an ASIN-shaped query finds the book
 *   itself — and takes the `region` that selects the Audible catalog.
 *   Single-book lookups only, never a crawl (#407): the API pages
 *   nothing, and this client lists nothing.
 * - A 404 is every kind of "no record here": an unknown ASIN, one the
 *   region does not carry (REGION_UNAVAILABLE) and a delisted product
 *   (PRODUCT_DELISTED) — all map to not_found. The chapters endpoint also
 *   answers 404 for a book without chapter data. The typed error envelope
 *   (`{ error: { code, message } }`) and the string one
 *   (`{ error: "Bad Request" }`) both stay inside the client.
 * - Book ASINs are ten characters of letters and digits, and not all of
 *   them start with a "B" (live-verified: "1980035962"); the guard takes
 *   that shape, and uppercases the key — ASINs are case-insensitive.
 * - The author search repeats an author under several of its matches
 *   (live-verified: one ASIN answered nine times); it dedupes by ASIN.
 * - `summary` is the publisher's blurb as HTML, `description` the short
 *   plain one — the description answers with the sanitized summary when
 *   the book carries one (#408's sanitizer, whose named-entity table #407
 *   extends for the codes these sources carry).
 * - `position` in a series is text ("Book 1", "2, Dramatized
 *   Adaptation"); parseSeriesPosition cleans it to the number it stands
 *   for, and a position that is not one number stays null.
 */

const AUDNEXUS_BASE_URL = 'https://api.audnex.us';
const DEFAULT_TIMEOUT_MS = 10_000;
/** One request per second: comfortably under the service's own limits (#407). */
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 1_000;
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
/**
 * Lookups allowed to wait for a throttle slot: at the default interval the
 * last one starts within ~9 s, inside DEFAULT_TIMEOUT_MS; any more are
 * refused as rate_limited rather than left hanging.
 */
const MAX_QUEUED_REQUESTS = 8;
/** Mirrors the books module's search bound (#43). */
const MAX_QUERY_LENGTH = 100;
/** The author search's own bound: the API needs at least two characters. */
const MIN_AUTHOR_NAME_LENGTH = 2;
/** ASINs are ten characters of letters and digits (#407, live-verified). */
const ASIN_PATTERN = /^[A-Za-z0-9]{10}$/;
/** The repo URL is the contact, the way the OpenLibrary client's is (#43). */
const DEFAULT_USER_AGENT = 'Mediarr (https://github.com/brandenk514/Mediarr)';

export interface AudnexusClientOptions {
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: AudnexusFetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  cacheTtlMs?: number;
  /** Overrides the default User-Agent. */
  userAgent?: string;
}

export interface AudnexusFetchResponse {
  status: number;
  json(): Promise<unknown>;
}

export type AudnexusFetch = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<AudnexusFetchResponse>;

// --- Upstream response shapes -------------------------------------------
// Audnexus answers with full records and omits optional fields freely, so
// the loose fields validate loosely and normalize through the toNullable*
// helpers — never guessed. Every shape below was live-verified against the
// real API on 2027-01-01 (issue #407); the OpenAPI source is in the
// service's repository (docs/spec/audnexus.yaml).

/**
 * zod v4 requires a key to be present for bare `z.unknown()`, and the
 * service omits optional fields entirely — every loose field goes through
 * this (same posture as the OpenLibrary client).
 */
const looseField = z.unknown().optional();

const personSchema = z.object({ asin: looseField, name: looseField });
const genreSchema = z.object({ name: looseField, type: looseField });
const tagSchema = z.object({ name: looseField });
const seriesSchema = z.object({ name: looseField, position: looseField });

const bookSchema = z.object({
  asin: looseField,
  title: looseField,
  subtitle: looseField,
  description: looseField,
  summary: looseField,
  authors: z.array(personSchema).nullish(),
  narrators: z.array(personSchema).nullish(),
  publisherName: looseField,
  releaseDate: looseField,
  language: looseField,
  isbn: looseField,
  genres: z.array(genreSchema).nullish(),
  tags: z.array(tagSchema).nullish(),
  formatType: looseField,
  isAdult: looseField,
  runtimeLengthMin: looseField,
  seriesPrimary: seriesSchema.nullish(),
  seriesSecondary: seriesSchema.nullish(),
  image: looseField,
});

/** The book search answers with an array of full book records. */
const bookSearchSchema = z.array(bookSchema);

const authorSchema = z.object({
  asin: looseField,
  name: looseField,
  description: looseField,
  image: looseField,
});

const authorSearchSchema = z.array(z.object({ asin: looseField, name: looseField }));

const chapterEntrySchema = z.object({
  lengthMs: looseField,
  startOffsetMs: looseField,
  title: looseField,
});

const chapterSchema = z.object({
  chapters: z.array(chapterEntrySchema).nullish(),
});

type Book = z.infer<typeof bookSchema>;

function toNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Guards a region against the shared enum before any request leaves: the
 * settings store validates it too (#407), but the provider must not trust
 * its callers — an unknown region would ask the API for a catalog it
 * refuses.
 */
function toRegion(value: string): AudiobookMetadataRegion {
  const parsed = AUDIOBOOK_METADATA_REGION.safeParse(value);
  if (!parsed.success) {
    throw new TypeError('audiobook metadata request rejected: unknown region');
  }
  return parsed.data;
}

/**
 * Guards and normalizes an ASIN for the path (#407): ten characters of
 * letters and digits — the shape the real catalog carries, "B"-prefixed
 * and plain-numeric alike — uppercased, because ASINs are
 * case-insensitive. A malformed key throws before any request leaves, the
 * way the OpenLibrary client guards its OLIDs (#43).
 */
function toPathAsin(value: string): string {
  if (!ASIN_PATTERN.test(value)) {
    throw new TypeError('audiobook metadata request rejected: invalid ASIN');
  }
  return value.toUpperCase();
}

/** Guards the search text: trimmed, not empty, within the shared bound. */
function toSearchQuery(query: string): string {
  const trimmed = query.trim();
  if (trimmed === '' || trimmed.length > MAX_QUERY_LENGTH) {
    throw new TypeError('audiobook metadata request rejected: invalid search query');
  }
  return trimmed;
}

/** Guards the author name: the API's own minimum of two characters. */
function toAuthorName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < MIN_AUTHOR_NAME_LENGTH || trimmed.length > MAX_QUERY_LENGTH) {
    throw new TypeError('audiobook metadata request rejected: invalid author name');
  }
  return trimmed;
}

/**
 * Builds request URLs against the fixed Audnexus host. Path segments are
 * fixed strings or guard-validated ASINs; all user input goes through
 * searchParams, where the URL API encodes it — the host and scheme can
 * never be influenced by callers.
 */
function buildAudnexusUrl(
  pathSegments: ReadonlyArray<string>,
  query: Record<string, string>,
): string {
  const url = new URL(AUDNEXUS_BASE_URL);
  url.pathname = `/${pathSegments.join('/')}`;
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

/** A credit (author or narrator): the name stands, the ASIN may be missing. */
function toCredits(value: unknown): AudiobookMetadataCredit[] {
  if (!Array.isArray(value)) return [];
  const credits: AudiobookMetadataCredit[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { asin, name } = entry as { asin?: unknown; name?: unknown };
    const creditName = toNullableString(name);
    // A credit with no name is not a credit — dropped, never invented.
    if (creditName === null) continue;
    credits.push({ asin: toNullableString(asin), name: creditName });
  }
  return credits;
}

/**
 * The book's genres and tags (#407): the source's genre array carries
 * browse nodes of both kinds — `type: "genre"` categories and
 * `type: "tag"` ones — and its tag array carries the editorial tags.
 * Genres take the genre nodes; tags take everything else. Both dedupe the
 * way the module dedupes names (#405), so a repeated name never lands
 * twice.
 */
function toGenresAndTags(book: Book): { genres: string[]; tags: string[] } {
  const genres: string[] = [];
  const tags: string[] = [];
  for (const entry of book.genres ?? []) {
    const name = toNullableString(entry.name);
    if (name === null) continue;
    if (entry.type === 'genre') genres.push(name);
    else tags.push(name);
  }
  for (const entry of book.tags ?? []) {
    const name = toNullableString(entry.name);
    if (name !== null) tags.push(name);
  }
  return { genres: dedupeNames(genres), tags: dedupeNames(tags) };
}

/** The primary series first, then the secondary; a nameless entry is none. */
function toSeries(book: Book): AudiobookMetadataSeries[] {
  const series: AudiobookMetadataSeries[] = [];
  for (const entry of [book.seriesPrimary, book.seriesSecondary]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const name = toNullableString(entry.name);
    if (name === null) continue;
    series.push({
      name,
      sequence: parseSeriesPosition(toNullableString(entry.position)),
    });
  }
  return series;
}

/**
 * The description (#407): the source's full blurb — its `summary`, HTML —
 * sanitized to plain text, falling back to its short `description` when
 * the book carries no summary. Both empty is no description; the
 * sanitizer's named-entity table (#408 extended by #407) decodes the
 * codes these sources carry on the way.
 */
function toDescription(book: Book): string | null {
  const summary = sanitizeAudiobookDescription(toNullableString(book.summary) ?? '');
  if (summary !== '') return summary;
  const description = sanitizeAudiobookDescription(toNullableString(book.description) ?? '');
  return description === '' ? null : description;
}

/** "abridged" and "unabridged" are the source's two answers; anything else says neither. */
function toAbridged(value: unknown): boolean | null {
  if (value === 'abridged') return true;
  if (value === 'unabridged') return false;
  return null;
}

/** The book's identity; a record without both is not a book this client can name. */
function bookIdentity(book: Book): { asin: string; title: string } | null {
  const asin = toNullableString(book.asin);
  const title = toNullableString(book.title);
  return asin === null || title === null ? null : { asin, title };
}

function toBookMetadata(book: Book): AudiobookBookMetadata {
  const identity = bookIdentity(book);
  if (identity === null) {
    throw new AudiobookMetadataError('invalid_response');
  }
  const { genres, tags } = toGenresAndTags(book);
  return {
    asin: identity.asin,
    title: identity.title,
    subtitle: toNullableString(book.subtitle),
    description: toDescription(book),
    authors: toCredits(book.authors),
    narrators: toCredits(book.narrators),
    publisher: toNullableString(book.publisherName),
    releaseDate: toNullableString(book.releaseDate),
    language: toNullableString(book.language),
    isbn: toNullableString(book.isbn),
    genres,
    tags,
    abridged: toAbridged(book.formatType),
    explicit: typeof book.isAdult === 'boolean' ? book.isAdult : null,
    runtimeMinutes: toFiniteNumber(book.runtimeLengthMin),
    series: toSeries(book),
    coverImageUrl: toNullableString(book.image),
  };
}

/**
 * The chapters (#407), in the order the source lists them: a chapter
 * without a usable start is dropped, never guessed; its end is the start
 * plus its length, null when the source gives it no length.
 */
function toChapters(body: z.infer<typeof chapterSchema>): AudiobookChapterMetadata[] {
  const chapters: AudiobookChapterMetadata[] = [];
  for (const entry of body.chapters ?? []) {
    const startMs = toFiniteNumber(entry.startOffsetMs);
    if (startMs === null || startMs < 0) continue;
    const lengthMs = toFiniteNumber(entry.lengthMs);
    chapters.push({
      startMs,
      endMs: lengthMs !== null && lengthMs >= 0 ? startMs + lengthMs : null,
      title: toNullableString(entry.title),
    });
  }
  return chapters;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Maps a thrown fetch error to a static reason code (mirrors clients.ts). */
function classifyFetchError(error: unknown): 'timeout' | 'unreachable' {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return 'timeout';
  }
  return 'unreachable';
}

export function createAudnexusClient(
  options: AudnexusClientOptions = {},
): AudiobookMetadataProvider {
  const fetchImpl: AudnexusFetch = options.fetchImpl ?? globalThis.fetch;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const minIntervalMs = options.minRequestIntervalMs ?? DEFAULT_MIN_REQUEST_INTERVAL_MS;
  const lookups = createProviderLookups({
    now,
    ttlMs: options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
  });

  // -Infinity so the first request is never throttled.
  let lastRequestAt = Number.NEGATIVE_INFINITY;
  // Serialize slot reservations so parallel calls cannot read the same
  // lastRequestAt and fire together (#299).
  let throttleTail: Promise<void> = Promise.resolve();
  let queuedRequests = 0;

  const baseHeaders: Record<string, string> = {
    accept: 'application/json',
    'user-agent': userAgent,
  };

  /** An abandoned request gives up its place at once, and its turn when that comes. */
  async function waitForThrottleSlot(abandoned?: AbortSignal): Promise<void> {
    abandoned?.throwIfAborted();
    if (queuedRequests >= MAX_QUEUED_REQUESTS) {
      throw new AudiobookMetadataError('rate_limited');
    }
    queuedRequests += 1;
    let isQueued = true;
    const leaveQueue = () => {
      if (isQueued) queuedRequests -= 1;
      isQueued = false;
    };
    abandoned?.addEventListener('abort', leaveQueue, { once: true });
    const previous = throttleTail;
    let release: (() => void) | undefined;
    throttleTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      abandoned?.throwIfAborted();
      const waitMs = lastRequestAt + minIntervalMs - now();
      if (waitMs > 0) {
        await sleep(waitMs);
        abandoned?.throwIfAborted();
      }
      lastRequestAt = now();
    } finally {
      abandoned?.removeEventListener('abort', leaveQueue);
      leaveQueue();
      release?.();
    }
  }

  async function throttledFetch(
    url: string,
    abandoned?: AbortSignal,
  ): Promise<AudnexusFetchResponse> {
    await waitForThrottleSlot(abandoned);
    try {
      return await fetchImpl(url, {
        headers: baseHeaders,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new AudiobookMetadataError(classifyFetchError(error));
    }
  }

  const request = <T>(url: string, schema: z.ZodType<T>): Promise<T> =>
    lookups.get(url, (abandoned) => load(url, schema, abandoned));

  async function load<T>(url: string, schema: z.ZodType<T>, abandoned: AbortSignal): Promise<T> {
    const response = await throttledFetch(url, abandoned);

    // The service's 404s are every kind of "no record here": an unknown
    // ASIN, one the region does not carry (REGION_UNAVAILABLE) and a
    // delisted product (PRODUCT_DELISTED) — no record to answer with in
    // any of them (#407).
    if (response.status === 404) {
      throw new AudiobookMetadataError('not_found');
    }
    if (response.status === 429) {
      throw new AudiobookMetadataError('rate_limited');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new AudiobookMetadataError('upstream');
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new AudiobookMetadataError('invalid_response');
    }
    // Error bodies carrying a string `error` map to the static reason; the
    // upstream text never leaves the client.
    if (
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof (body as { error: unknown }).error === 'string'
    ) {
      throw new AudiobookMetadataError('invalid_response');
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new AudiobookMetadataError('invalid_response');
    }

    return parsed.data;
  }

  return {
    async searchBooks(
      query: string,
      region: AudiobookMetadataRegion,
    ): Promise<AudiobookMetadataSearchHit[]> {
      const text = toSearchQuery(query);
      const store = toRegion(region);
      const body = await request(
        buildAudnexusUrl(['books', 'search'], { q: text, region: store }),
        bookSearchSchema,
      );
      const hits: AudiobookMetadataSearchHit[] = [];
      for (const book of body) {
        // A record the search answers with that this client cannot name is
        // dropped, never guessed — the same posture as the OpenLibrary client.
        const identity = bookIdentity(book);
        if (identity === null) continue;
        hits.push({
          asin: identity.asin,
          title: identity.title,
          authorNames: dedupeNames(toCredits(book.authors).map((credit) => credit.name)),
          coverImageUrl: toNullableString(book.image),
          runtimeMinutes: toFiniteNumber(book.runtimeLengthMin),
          releaseDate: toNullableString(book.releaseDate),
        });
      }
      return hits;
    },

    async getBook(
      asin: string,
      region: AudiobookMetadataRegion,
    ): Promise<AudiobookBookMetadata> {
      const key = toPathAsin(asin);
      const store = toRegion(region);
      return toBookMetadata(
        await request(buildAudnexusUrl(['books', key], { region: store }), bookSchema),
      );
    },

    async getChapters(
      asin: string,
      region: AudiobookMetadataRegion,
    ): Promise<AudiobookChapterMetadata[]> {
      const key = toPathAsin(asin);
      const store = toRegion(region);
      return toChapters(
        await request(
          buildAudnexusUrl(['books', key, 'chapters'], { region: store }),
          chapterSchema,
        ),
      );
    },

    async searchAuthors(name: string): Promise<AudiobookAuthorSearchHit[]> {
      const authorName = toAuthorName(name);
      const body = await request(
        buildAudnexusUrl(['authors'], { name: authorName }),
        authorSearchSchema,
      );
      // The source repeats an author under several of its matches
      // (live-verified 2027-01-01); dedupe by ASIN, keeping the first
      // spelling, the way the module dedupes names (#405).
      const seen = new Set<string>();
      const hits: AudiobookAuthorSearchHit[] = [];
      for (const entry of body) {
        const authorAsin = toNullableString(entry.asin);
        const authorHitName = toNullableString(entry.name);
        if (authorAsin === null || authorHitName === null) continue;
        if (seen.has(authorAsin)) continue;
        seen.add(authorAsin);
        hits.push({ asin: authorAsin, name: authorHitName });
      }
      return hits;
    },

    async getAuthor(
      asin: string,
      region: AudiobookMetadataRegion,
    ): Promise<AudiobookAuthorMetadata> {
      const key = toPathAsin(asin);
      const store = toRegion(region);
      const body = await request(
        buildAudnexusUrl(['authors', key], { region: store }),
        authorSchema,
      );
      const authorAsin = toNullableString(body.asin);
      const authorName = toNullableString(body.name);
      if (authorAsin === null || authorName === null) {
        throw new AudiobookMetadataError('invalid_response');
      }
      const biography = sanitizeAudiobookDescription(toNullableString(body.description) ?? '');
      return {
        asin: authorAsin,
        name: authorName,
        biography: biography === '' ? null : biography,
        imageUrl: toNullableString(body.image),
      };
    },
  };
}