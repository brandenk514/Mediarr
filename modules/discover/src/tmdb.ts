import { z } from 'zod';
import type { TmdbTransport } from '@mediarr/tmdb';
import {
  backdropUrlsFor,
  DISCOVER_MAX_PAGE,
  tmdbImageUrlAt,
  type DiscoverGenreDto,
  type DiscoverPageDto,
  type DiscoverTitleDetailDto,
  type DiscoverTitleDto,
  type DiscoverTitleType,
} from '@mediarr/shared';

/** A title as TMDB knows it, before the library status is added. */
export type TmdbTitle = Omit<DiscoverTitleDto, 'status' | 'libraryId'>;
export type TmdbPage = Omit<DiscoverPageDto, 'titles'> & { titles: TmdbTitle[] };
export type TmdbTitleDetail = TmdbTitle &
  Omit<DiscoverTitleDetailDto, keyof DiscoverTitleDto | 'recommendations'> & {
    recommendations: TmdbTitle[];
  };

/**
 * What Discover reads from TMDB (#341). Failures are the transport's
 * TmdbError with a static reason code.
 */
export interface DiscoverProvider {
  /** This week's trending titles; without a type, movies and series together. */
  trending(type: DiscoverTitleType | null, page: number): Promise<TmdbPage>;
  /** The most popular titles that come out between the two dates, both included. */
  upcoming(type: DiscoverTitleType, from: string, to: string, page: number): Promise<TmdbPage>;
  /** The most popular titles, of one genre or of all. */
  browse(type: DiscoverTitleType, genreId: number | null, page: number): Promise<TmdbPage>;
  /** Titles by name; without a type, movies and series together. */
  search(type: DiscoverTitleType | null, query: string, page: number): Promise<TmdbPage>;
  genres(type: DiscoverTitleType): Promise<DiscoverGenreDto[]>;
  /** Null when TMDB has no such title, or it is an adult one. */
  title(type: DiscoverTitleType, tmdbId: number): Promise<TmdbTitleDetail | null>;
}

const POSTER_WIDTH = 500;
const PHOTO_WIDTH = 185;
const MAX_CAST = 12;
const MAX_RECOMMENDATIONS = 12;

// TMDB mixes null, "" and absent for unknown values.
const text = z
  .string()
  .nullish()
  .transform((value) => value?.trim() || null);
const number = z
  .number()
  .nullish()
  .transform((value) => value ?? null);

/** Movies have `title` and `release_date` where series have `name` and `first_air_date`. */
const titleSchema = z.object({
  id: z.number().int(),
  /** Only in lists that mix types. */
  media_type: text,
  title: text,
  name: text,
  overview: text,
  poster_path: text,
  backdrop_path: text,
  release_date: text,
  first_air_date: text,
  vote_average: number,
  vote_count: number,
  adult: z.boolean().nullish(),
});
type RawTitle = z.infer<typeof titleSchema>;

/** One entry that does not parse costs that entry, not the whole list. */
function listOf<T>(schema: z.ZodType<T>) {
  return z.array(z.unknown()).transform((entries) =>
    entries.flatMap((entry) => {
      const parsed = schema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
  );
}

const pageSchema = z.object({
  page: z.number().int(),
  total_pages: z.number().int(),
  results: listOf(titleSchema),
});

const genreSchema = z.object({ id: z.number().int(), name: z.string() });
const personSchema = z.object({ id: z.number().int(), name: z.string(), profile_path: text });

const detailSchema = titleSchema.extend({
  genres: listOf(genreSchema).nullish(),
  runtime: number,
  number_of_seasons: number,
  created_by: listOf(personSchema).nullish(),
  credits: z
    .object({
      cast: listOf(personSchema.extend({ character: text })).nullish(),
      crew: listOf(personSchema.extend({ job: text })).nullish(),
    })
    .nullish(),
  // Counts every season of a series, where `credits` has the latest one only.
  aggregate_credits: z
    .object({
      cast: listOf(
        personSchema.extend({ roles: listOf(z.object({ character: text })).nullish() }),
      ).nullish(),
    })
    .nullish(),
  videos: z
    .object({
      results: listOf(
        z.object({ site: text, type: text, key: text, official: z.boolean().nullish() }),
      ).nullish(),
    })
    .nullish(),
  recommendations: z.object({ results: listOf(titleSchema).nullish() }).nullish(),
});
type RawDetail = z.infer<typeof detailSchema>;

const tmdbType = (type: DiscoverTitleType) => (type === 'movie' ? 'movie' : 'tv');

function typeOf(raw: RawTitle): DiscoverTitleType | null {
  if (raw.media_type === 'movie') return 'movie';
  return raw.media_type === 'tv' ? 'series' : null;
}

/** Null for what Discover leaves out: people, adult titles, and entries without a name. */
function toTitle(raw: RawTitle, type: DiscoverTitleType | null): TmdbTitle | null {
  const name = type === 'movie' ? raw.title : raw.name;
  if (type === null || name === null || raw.adult === true) return null;
  const date = type === 'movie' ? raw.release_date : raw.first_air_date;
  return {
    type,
    tmdbId: raw.id,
    title: name,
    overview: raw.overview,
    posterUrl: raw.poster_path && tmdbImageUrlAt(POSTER_WIDTH, raw.poster_path),
    ...backdropUrlsFor({ backdropPath: raw.backdrop_path }),
    releaseDate: date !== null && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    // Without votes TMDB says 0, which would read as a terrible title.
    score: raw.vote_count ? raw.vote_average : null,
  };
}

function toTitles(entries: RawTitle[], type: DiscoverTitleType | null): TmdbTitle[] {
  return entries.flatMap((raw) => toTitle(raw, type ?? typeOf(raw)) ?? []);
}

function toPerson(raw: z.infer<typeof personSchema>) {
  return {
    tmdbId: raw.id,
    name: raw.name,
    photoUrl: raw.profile_path && tmdbImageUrlAt(PHOTO_WIDTH, raw.profile_path),
  };
}

/** An official trailer on YouTube before any other one. The key ends up in a link. */
function trailerUrl(videos: RawDetail['videos']): string | null {
  const trailers = (videos?.results ?? []).filter(
    ({ site, type, key }) =>
      site === 'YouTube' && type === 'Trailer' && key !== null && /^[\w-]{1,64}$/.test(key),
  );
  const trailer = trailers.find(({ official }) => official) ?? trailers[0];
  return trailer ? `https://www.youtube.com/watch?v=${trailer.key}` : null;
}

function castOf(raw: RawDetail, type: DiscoverTitleType): TmdbTitleDetail['cast'] {
  const cast =
    type === 'movie'
      ? (raw.credits?.cast ?? [])
      : (raw.aggregate_credits?.cast ?? []).map((person) => ({
          ...person,
          character: person.roles?.find(({ character }) => character !== null)?.character ?? null,
        }));
  return cast
    .slice(0, MAX_CAST)
    .map((person) => ({ ...toPerson(person), character: person.character }));
}

export function createDiscoverProvider(transport: TmdbTransport): DiscoverProvider {
  async function list(
    path: readonly string[],
    type: DiscoverTitleType | null,
    query: Record<string, string | number>,
  ): Promise<TmdbPage> {
    const body = await transport.getJson(path, pageSchema, query);
    return {
      page: body.page,
      totalPages: Math.min(body.total_pages, DISCOVER_MAX_PAGE),
      titles: toTitles(body.results, type),
    };
  }

  return {
    trending: (type, page) =>
      list(['trending', type ? tmdbType(type) : 'all', 'week'], type, { page }),

    // TMDB's own lists differ from this: "upcoming" has movies that are out
    // already, and "on the air" has series that started long ago.
    upcoming(type, from, to, page) {
      const date = type === 'movie' ? 'primary_release_date' : 'first_air_date';
      return list(['discover', tmdbType(type)], type, {
        [`${date}.gte`]: from,
        [`${date}.lte`]: to,
        sort_by: 'popularity.desc',
        include_adult: 'false',
        page,
      });
    },

    browse: (type, genreId, page) =>
      list(['discover', tmdbType(type)], type, {
        ...(genreId !== null && { with_genres: genreId }),
        sort_by: 'popularity.desc',
        include_adult: 'false',
        page,
      }),

    search: (type, query, page) =>
      list(['search', type ? tmdbType(type) : 'multi'], type, {
        query,
        include_adult: 'false',
        page,
      }),

    async genres(type) {
      const body = await transport.getJson(
        ['genre', tmdbType(type), 'list'],
        z.object({ genres: listOf(genreSchema) }),
      );
      return body.genres;
    },

    async title(type, tmdbId) {
      const credits = type === 'movie' ? 'credits' : 'aggregate_credits';
      const raw = await transport.getJson([tmdbType(type), tmdbId], detailSchema, {
        append_to_response: `${credits},videos,recommendations`,
      });
      const title = toTitle(raw, type);
      if (title === null) return null;
      const makers =
        type === 'movie'
          ? (raw.credits?.crew ?? []).filter(({ job }) => job === 'Director')
          : (raw.created_by ?? []);
      return {
        ...title,
        genres: raw.genres ?? [],
        // TMDB says 0 while a movie's length is unknown.
        runtimeMinutes: type === 'movie' ? raw.runtime || null : null,
        seasonCount: type === 'series' ? raw.number_of_seasons : null,
        makers: makers.map(toPerson),
        cast: castOf(raw, type),
        trailerUrl: trailerUrl(raw.videos),
        recommendations: toTitles(raw.recommendations?.results ?? [], type).slice(
          0,
          MAX_RECOMMENDATIONS,
        ),
      };
    },
  };
}
