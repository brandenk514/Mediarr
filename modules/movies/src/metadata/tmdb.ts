import { z } from 'zod';
import {
  createTmdbTransport,
  TmdbError,
  type TmdbFetch,
  type TmdbTransport,
} from '@mediarr/tmdb';
import type { MovieMetadata, MovieMetadataSearchHit } from '@mediarr/shared';
import { toReleaseYear } from './refresh.js';
import {
  MovieMetadataError,
  type MovieExternalMatch,
  type MovieMetadataOptions,
  type MovieMetadataProvider,
  type MovieMetadataSearchOptions,
} from './types.js';

export type { TmdbFetch, TmdbFetchResponse } from '@mediarr/tmdb';

/**
 * TMDB (themoviedb.org) metadata client — the movie metadata provider
 * (issue #34). Mirrors the TV module's client (issue #23) on the shared
 * @mediarr/tmdb transport (issue #340): the transport owns the URL builder,
 * v3/v4 credentials, timeout, throttle, bounded cache and static error
 * codes; this module keeps the movie response schemas and the domain
 * mapping, aimed at /search/movie, /movie/{id} and /find (#640).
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
      // The original-language title (#640: "titles in another language"
      // is an acceptance point): file identification compares it, because
      // a search answered in one language names a movie in another.
      original_title: nullableString,
      overview: nullableString,
      poster_path: nullableString,
      release_date: nullableString,
    }),
  ),
});

// The cross-reference body (#640): /find answers with one array per media
// type; identification asks for movies only and reads the first hit. An
// unknown id answers 200 with empty arrays, never an error.
const findResponseSchema = z.object({
  movie_results: z
    .array(
      z.object({
        id: z.number(),
        title: z.string(),
        release_date: nullableString,
      }),
    )
    .nullish(),
});

/**
 * The IMDb id shape TMDB's cross-reference accepts (#640). Exported so
 * the identification code that reads ids out of names and NFOs applies
 * the same rule the client enforces (#687 review): one pattern, three
 * readers — never a copy per site.
 */
export const IMDb_ID_PATTERN = /^tt\d{2,12}$/;

// The per-country release dates (#519): the body of
// /movie/{id}/release_dates, which the movie lookup also receives nested
// under its own key through append_to_response=images,release_dates. TMDB
// groups the dates by country; each entry carries the documented release
// types: 1 Premiere, 2 Theatrical (limited), 3 Theatrical, 4 Digital,
// 5 Physical, 6 TV.
const releaseDatesResponseSchema = z.object({
  results: z
    .array(
      z.object({
        iso_3166_1: nullableString,
        release_dates: z
          .array(
            z.object({
              release_date: nullableString,
              type: z.number().nullish(),
            }),
          )
          .nullish(),
      }),
    )
    .nullish(),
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
  // The appended release dates (#519 review): asked for with
  // append_to_response=images,release_dates — the same per-country body
  // the standalone endpoint returns, nested under its own key, so the
  // refresh costs one request per movie instead of two.
  release_dates: releaseDatesResponseSchema.nullish(),
});

function toNullable(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

// The cinema date is the theatrical family — types 2 and 3 (#519 review):
// a type 1 premiere is often a festival screening months before the movie
// is in cinemas, so counting 90 days from it starts the search while the
// movie is still in cinemas, or before. The premiere stands in only when
// the country has neither theatrical type.
const THEATRICAL_RELEASE_TYPES = new Set([2, 3]);
const PREMIERE_RELEASE_TYPE = 1;
const DIGITAL_RELEASE_TYPE = 4;
const PHYSICAL_RELEASE_TYPE = 5;

const RELEASE_DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * TMDB reports release dates as "YYYY-MM-DDT00:00:00.000Z" (older bodies
 * carry the bare date). The released rule works on calendar days, so the
 * date part is what gets stored — validated by round-trip like
 * toReleaseYear, so a calendar-invalid date is unknown, never a wrong day.
 */
function toReleaseDateOnly(value: string | null): string | null {
  if (value === null) return null;
  const datePart = value.slice(0, 10);
  if (!RELEASE_DATE_ONLY.test(datePart)) return null;
  const parsed = new Date(`${datePart}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== datePart) {
    return null;
  }
  return datePart;
}

/** The earliest of two YYYY-MM-DD dates (they sort chronologically). */
function earlierDate(current: string | null, candidate: string): string {
  return current === null || candidate < current ? candidate : current;
}

/**
 * The country's release dates from an appended release_dates body (#519).
 * The cinema date is the earliest theatrical entry (types 2 and 3); a
 * premiere (type 1) — often a festival screening months before the movie
 * is in cinemas — stands in only when the country has neither. Digital and
 * physical are the earliest entries of their types. Entries with no
 * parseable date or no type are unknown, never a wrong day.
 */
function countryReleaseDates(
  appended: z.infer<typeof movieResponseSchema>['release_dates'],
  country: string,
): Pick<MovieMetadata, 'theatricalReleaseDate' | 'digitalReleaseDate' | 'physicalReleaseDate'> {
  let theatrical: string | null = null;
  let premiere: string | null = null;
  let digital: string | null = null;
  let physical: string | null = null;
  for (const entry of appended?.results ?? []) {
    // The setting is validated as an upper-case ISO 3166-1 alpha-2
    // code and TMDB reports iso_3166_1 in the same shape (#519).
    if (entry.iso_3166_1 !== country) continue;
    for (const release of entry.release_dates ?? []) {
      const date = toReleaseDateOnly(release.release_date);
      const type = release.type;
      if (date === null || type === null || type === undefined) continue;
      if (THEATRICAL_RELEASE_TYPES.has(type)) {
        theatrical = earlierDate(theatrical, date);
      } else if (type === PREMIERE_RELEASE_TYPE) {
        premiere = earlierDate(premiere, date);
      } else if (type === DIGITAL_RELEASE_TYPE) {
        digital = earlierDate(digital, date);
      } else if (type === PHYSICAL_RELEASE_TYPE) {
        physical = earlierDate(physical, date);
      }
    }
  }
  return {
    theatricalReleaseDate: theatrical ?? premiere,
    digitalReleaseDate: digital,
    physicalReleaseDate: physical,
  };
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
  images: z.infer<typeof movieResponseSchema>['images'],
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
    async searchMovies(
      query: string,
      options?: MovieMetadataSearchOptions,
    ): Promise<MovieMetadataSearchHit[]> {
      // The year narrows the search server-side (#640): a file's name
      // carries the year, and a search that knows it finds the movie
      // instead of the franchise. The transport URL-encodes the value.
      const year = options?.year;
      const body = await request(['search', 'movie'], searchResponseSchema, {
        query,
        page: 1,
        ...(year === undefined ? {} : { year: toPathId(year, 'year') }),
      });
      return body.results.slice(0, SEARCH_PAGE_SIZE).map((hit) => ({
        tmdbId: hit.id,
        title: hit.title,
        originalTitle: hit.original_title,
        overview: hit.overview,
        posterUrl: toImageUrl(hit.poster_path),
        releaseDate: hit.release_date,
      }));
    },

    async findByImdbId(imdbId: string): Promise<MovieExternalMatch | null> {
      // A malformed id is not a TMDB miss but a bad request; identification
      // only ever passes what its name rules parsed, and the guard keeps a
      // hand-built call from spending quota on it.
      if (!IMDb_ID_PATTERN.test(imdbId)) {
        throw new TypeError('TMDB request rejected: invalid IMDb id');
      }
      // The id is a path segment, not a query parameter (#687 review):
      // /3/find/{external_id}?external_source=imdb_id — the query form
      // answers 404, and the whole IMDb step of identification fails on
      // every file.
      const body = await request(['find', imdbId], findResponseSchema, {
        external_source: 'imdb_id',
      });
      const [first] = body.movie_results ?? [];
      if (first === undefined) {
        return null;
      }
      return { tmdbId: first.id, title: first.title, year: toReleaseYear(first.release_date) };
    },

    async getMovie(tmdbId: number, options?: MovieMetadataOptions): Promise<MovieMetadata | null> {
      // The images ride the same request (#586 review):
      // append_to_response=images with include_image_language=null returns
      // the language-null backdrops — the ones without the title drawn on
      // them. The release dates ride it too whenever a country is asked
      // for (#519 review): one request per movie, never a second one per
      // movie per day.
      const country = options?.releaseDateCountry;
      const body = await request(['movie', toPathId(tmdbId, 'movie id')], movieResponseSchema, {
        append_to_response: country === undefined ? 'images' : 'images,release_dates',
        include_image_language: 'null',
      });
      // The textless backdrop wins; the plain default is the fallback.
      const backdropPath = pickTextlessBackdrop(body.images) ?? body.backdrop_path;
      return {
        tmdbId: body.id,
        title: body.title,
        overview: body.overview,
        posterUrl: toImageUrl(body.poster_path),
        backdropUrl: toImageUrl(backdropPath),
        // The bare path (#586): what the refresh stores, so the serving
        // layer can build tile- and featured-size URLs from it.
        backdropPath,
        releaseDate: body.release_date,
        // The country's dates (#519) ride the same body. Without a
        // country the fields stay absent, so callers that do not ask for
        // them never carry them.
        ...(country === undefined ? {} : countryReleaseDates(body.release_dates, country)),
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