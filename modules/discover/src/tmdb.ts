import { z } from 'zod';
import { TmdbError, type TmdbTransport } from '@mediarr/tmdb';
import {
  backdropUrlsFor,
  DISCOVER_MAX_PAGE,
  DISCOVER_SCORED_VOTES,
  tmdbImageUrlAt,
  type DiscoverCastDto,
  type DiscoverCollectionDto,
  type DiscoverCreditsDto,
  type DiscoverEpisodesDto,
  type DiscoverFilters,
  type DiscoverFoundPersonDto,
  type DiscoverGenreDto,
  type DiscoverNamedDto,
  type DiscoverPageDto,
  type DiscoverPersonDetailDto,
  type DiscoverSeriesStatus,
  type DiscoverSort,
  type DiscoverTitleDetailDto,
  type DiscoverTitleDto,
  type DiscoverTitleType,
  type TitleIdSearch,
} from '@mediarr/shared';

/** A title as TMDB knows it, before the library status is added. */
export type TmdbTitle = Omit<DiscoverTitleDto, 'status' | 'libraryId'> & {
  originalLanguage: string | null;
};
export type TmdbPage = Omit<DiscoverPageDto, 'titles'> & { titles: TmdbTitle[] };
export type TmdbBrowsePage = TmdbPage & { totalTitles: number | null };
/** What a user's settings add to the filters. */
export interface BrowseSettings {
  /** The original languages when no filter names one; none means all of them. */
  languages: string[];
  releaseRegion: string;
  streamingRegion: string;
  today: string;
}
export type TmdbTitleDetail = TmdbTitle &
  Omit<DiscoverTitleDetailDto, keyof DiscoverTitleDto | 'recommendations' | 'similar'> & {
    recommendations: TmdbTitle[];
    similar: TmdbTitle[];
  };
export type TmdbSearch = TmdbPage & { people: DiscoverFoundPersonDto[] };
export type TmdbCredits = Omit<DiscoverCreditsDto, 'title'> & { title: TmdbTitle };
export type TmdbCredit = TmdbTitle & { role: string | null };
export type TmdbPersonDetail = Omit<DiscoverPersonDetailDto, 'acting' | 'crew'> & {
  acting: TmdbCredit[];
  crew: TmdbCredit[];
};
export type TmdbCollection = Omit<DiscoverCollectionDto, 'titles'> & { titles: TmdbTitle[] };

/**
 * What Discover reads from TMDB (#341). Failures are the transport's
 * TmdbError with a static reason code.
 */
export interface DiscoverProvider {
  /** This week's trending titles; without a type, movies and series together. */
  trending(type: DiscoverTitleType | null, page: number): Promise<TmdbPage>;
  /**
   * The most popular titles that come out between the two dates, both included.
   * Movies go by their release in the region; TMDB has no such date for series.
   */
  upcoming(
    type: DiscoverTitleType,
    range: { from: string; to: string; region: string },
    languages: string[],
    page: number,
  ): Promise<TmdbPage>;
  /** The titles that match all filters, the most popular first unless they say otherwise. */
  browse(
    type: DiscoverTitleType,
    filters: DiscoverFilters,
    settings: BrowseSettings,
    page: number,
  ): Promise<TmdbBrowsePage>;
  /** The streaming services of a region, most used first. */
  services(type: DiscoverTitleType, region: string): Promise<DiscoverNamedDto[]>;
  /** The age ratings of movies in a region, mildest first; none where TMDB has no list. */
  ratings(region: string): Promise<string[]>;
  searchNames(kind: 'keyword' | 'studio', query: string): Promise<DiscoverNamedDto[]>;
  named(kind: 'keyword' | 'studio' | 'network', tmdbId: number): Promise<DiscoverNamedDto>;
  /** Titles and people by name; without a type, movies and series together. */
  search(type: DiscoverTitleType | null, query: string, page: number): Promise<TmdbSearch>;
  /** The titles of these types with this id: TMDB numbers movies and series separately. */
  findById(types: DiscoverTitleType[], search: TitleIdSearch): Promise<TmdbTitle[]>;
  genres(type: DiscoverTitleType): Promise<DiscoverGenreDto[]>;
  /**
   * Null when TMDB has no such title, or it is an adult one. A movie that is
   * still to come has its date in the region, as in `upcoming`.
   */
  title(
    type: DiscoverTitleType,
    tmdbId: number,
    at: { region: string; today: string },
  ): Promise<TmdbTitleDetail | null>;
  /** Everyone who worked on a title; null as for `title`. */
  credits(type: DiscoverTitleType, tmdbId: number): Promise<TmdbCredits | null>;
  /** The episodes of one season; null as for `title`. */
  season(tmdbId: number, seasonNumber: number): Promise<DiscoverEpisodesDto | null>;
  person(tmdbId: number): Promise<TmdbPersonDetail>;
  collection(tmdbId: number): Promise<TmdbCollection>;
}

export const MAX_TMDB_ID = 2_147_483_647;

const POSTER_WIDTH = 500;
const PHOTO_WIDTH = 185;
/** For someone's own page. TMDB names this size by its height. */
const LARGE_PHOTO_BASE = 'https://image.tmdb.org/t/p/h632';
const MAX_CAST = 12;
const MAX_RECOMMENDATIONS = 12;
/** Some actors voice dozens of characters in one series. */
const MAX_ROLES = 3;
/** The departments that come first in a list of the crew. */
const FIRST_DEPARTMENTS = ['Directing', 'Writing', 'Production'];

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
  original_language: text,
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
  total_results: number,
  results: listOf(titleSchema),
});

/** Also for studios, networks and keywords. */
const genreSchema = z.object({ id: z.number().int(), name: z.string() });
const personSchema = z.object({ id: z.number().int(), name: z.string(), profile_path: text });

const foundPersonSchema = personSchema.extend({
  known_for_department: text,
  adult: z.boolean().nullish(),
});

const searchSchema = z.object({
  page: z.number().int(),
  total_pages: z.number().int(),
  results: z.array(z.unknown()),
});

const detailSchema = titleSchema.extend({
  genres: listOf(genreSchema).nullish(),
  runtime: number,
  number_of_seasons: number,
  seasons: listOf(z.object({ season_number: z.number().int(), episode_count: number })).nullish(),
  belongs_to_collection: z.object({ id: z.number().int(), name: z.string() }).nullish().catch(null),
  created_by: listOf(personSchema).nullish(),
  production_companies: listOf(genreSchema).nullish(),
  networks: listOf(genreSchema).nullish(),
  // `keywords` for a movie, `results` for a series.
  keywords: z
    .object({ keywords: listOf(genreSchema).nullish(), results: listOf(genreSchema).nullish() })
    .nullish()
    .catch(null),
  credits: z
    .object({
      cast: listOf(personSchema.extend({ character: text })).nullish(),
      crew: listOf(personSchema.extend({ job: text, department: text })).nullish(),
    })
    .nullish(),
  // Counts every season of a series, where `credits` has the latest one only.
  aggregate_credits: z
    .object({
      cast: listOf(
        personSchema.extend({ roles: listOf(z.object({ character: text })).nullish() }),
      ).nullish(),
      crew: listOf(
        personSchema.extend({
          department: text,
          jobs: listOf(z.object({ job: text })).nullish(),
        }),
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
  similar: z.object({ results: listOf(titleSchema).nullish() }).nullish(),
  // Of every country, only for movies.
  release_dates: z
    .object({
      results: listOf(
        z.object({
          iso_3166_1: text,
          release_dates: listOf(z.object({ type: number, release_date: text })).nullish(),
        }),
      ).nullish(),
    })
    .nullish()
    .catch(null),
});
type RawDetail = z.infer<typeof detailSchema>;

const seasonSchema = z.object({
  episodes: listOf(
    z.object({ episode_number: z.number().int(), name: text, air_date: text }),
  ).nullish(),
});

const personDetailSchema = foundPersonSchema.extend({
  biography: text,
  birthday: text,
  deathday: text,
  combined_credits: z
    .object({
      cast: listOf(titleSchema.extend({ character: text })).nullish(),
      crew: listOf(titleSchema.extend({ job: text })).nullish(),
    })
    .nullish(),
});

const collectionSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  overview: text,
  parts: listOf(titleSchema).nullish(),
});

const findSchema = z.object({
  movie_results: listOf(titleSchema).nullish(),
  tv_results: listOf(titleSchema).nullish(),
});

/**
 * In cinemas, in a few cinemas, or digitally: not a premiere, a disc or TV. The
 * order matters: TMDB answers with the date of the first of these that a movie has.
 */
const RELEASE_TYPES = [3, 2, 4];

/** TMDB calls a studio a company. */
const NAMED_PATHS = { keyword: 'keyword', studio: 'company', network: 'network' };

const servicesSchema = z.object({
  results: listOf(
    z.object({
      provider_id: z.number().int(),
      provider_name: z.string(),
      display_priority: number,
      display_priorities: z.record(z.string(), z.number()).nullish().catch(null),
    }),
  ),
});

const ratingsSchema = z.object({
  certifications: z.record(
    z.string(),
    listOf(z.object({ certification: z.string().min(1), order: number })),
  ),
});

const STATUS_NUMBERS: Record<DiscoverSeriesStatus, number> = {
  returning: 0,
  planned: 1,
  in_production: 2,
  ended: 3,
  canceled: 4,
  pilot: 5,
};

/** TMDB's names for what it sorts by; only these two differ between movies and series. */
function sortField(type: DiscoverTitleType, sort: DiscoverSort): string {
  const [field, direction] = sort.split('.');
  const names = new Map([
    ['date', type === 'movie' ? 'primary_release_date' : 'first_air_date'],
    ['title', type === 'movie' ? 'title' : 'name'],
    ['score', 'vote_average'],
  ]);
  return `${names.get(field!) ?? field}.${direction}`;
}

/** Before the first film, and further off than anything that is announced. */
const FIRST_DATE = '1870-01-01';
const LAST_DATE = '2100-01-01';

/** The first release anywhere, which is also the date on the titles. Both ends or neither. */
function dateFilter(
  type: DiscoverTitleType,
  { from, to, sort }: DiscoverFilters,
  today: string,
): Record<string, string> {
  // "Newest" is what came out last, not a film that is announced for years from now.
  const isNewest = sort === 'date.desc' && to === undefined && (from === undefined || from <= today);
  // Those without a date would come first.
  const isOldest = sort === 'date.asc';
  if (from === undefined && to === undefined && !isNewest && !isOldest) return {};
  const field = type === 'movie' ? 'primary_release_date' : 'first_air_date';
  return {
    [`${field}.gte`]: from ?? FIRST_DATE,
    [`${field}.lte`]: to ?? (isNewest ? today : LAST_DATE),
  };
}

/** Everything that TMDB filters by. A value that is undefined is left out. */
function browseQuery(
  type: DiscoverTitleType,
  filters: DiscoverFilters,
  { languages, releaseRegion, streamingRegion, today }: BrowseSettings,
): Record<string, string | number> {
  const { sort = 'popularity.desc', minRuntime, maxRuntime, minScore, maxScore, status } = filters;
  const isScored = minScore !== undefined || maxScore !== undefined || sort.startsWith('score.');
  const query = {
    with_genres: filters.genre,
    ...languageFilter(filters.language === undefined ? languages : [filters.language]),
    ...dateFilter(type, filters, today),
    // A length of 0 is one that TMDB doesn't know.
    'with_runtime.gte': maxRuntime === undefined ? minRuntime : Math.max(minRuntime ?? 1, 1),
    'with_runtime.lte': maxRuntime,
    'vote_average.gte': minScore,
    'vote_average.lte': maxScore,
    'vote_count.gte': filters.minVotes ?? (isScored ? DISCOVER_SCORED_VOTES : undefined),
    ...(filters.rating !== undefined && {
      certification: filters.rating,
      certification_country: releaseRegion,
    }),
    // A comma stands for "and", and "|" for "or": one of them is enough to leave a title out.
    with_keywords: filters.keywords?.join(','),
    without_keywords: filters.withoutKeywords?.join('|'),
    with_companies: filters.studio,
    with_networks: filters.network,
    ...(filters.service !== undefined && {
      with_watch_providers: filters.service,
      watch_region: streamingRegion,
    }),
    with_status: status && STATUS_NUMBERS[status],
    sort_by: sortField(type, sort),
  };
  return Object.fromEntries(
    Object.entries(query).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])),
  );
}

/** Part of the address, and so of the key in the transport's cache. */
const languageFilter = (languages: string[]) =>
  languages.length > 0 && { with_original_language: languages.join('|') };

const tmdbType = (type: DiscoverTitleType) => (type === 'movie' ? 'movie' : 'tv');

function typeOf(raw: RawTitle): DiscoverTitleType | null {
  if (raw.media_type === 'movie') return 'movie';
  return raw.media_type === 'tv' ? 'series' : null;
}

function toDate(value: string | null): string | null {
  return value !== null && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/** The date that `upcoming` has for a movie in this region; null without one. */
function regionalDate(raw: RawDetail, region: string): string | null {
  const releases = (raw.release_dates?.results ?? [])
    .filter((country) => country.iso_3166_1 === region)
    .flatMap((country) => country.release_dates ?? []);
  for (const wanted of RELEASE_TYPES) {
    const [first] = releases
      // Here TMDB adds a time, which is always midnight.
      .flatMap(({ type, release_date }) =>
        type === wanted ? (toDate(release_date?.slice(0, 10) ?? null) ?? []) : [],
      )
      .sort();
    if (first !== undefined) return first;
  }
  return null;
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
    releaseDate: toDate(date),
    // Without votes TMDB says 0, which would read as a terrible title.
    score: raw.vote_count ? raw.vote_average : null,
    originalLanguage: raw.original_language,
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

function toFoundPerson(raw: z.infer<typeof foundPersonSchema>): DiscoverFoundPersonDto {
  return { ...toPerson(raw), knownFor: raw.known_for_department };
}

/**
 * TMDB lists someone again for each character and each job. This keeps the
 * first entry for each key, with the distinct words of all of them.
 */
function merged<T>(
  entries: T[],
  keyOf: (entry: T) => string | number,
  wordsOf: (entry: T) => (string | null)[],
): { entry: T; words: string[] }[] {
  const byKey = new Map<string | number, { entry: T; words: Set<string> }>();
  for (const entry of entries) {
    const key = keyOf(entry);
    const known = byKey.get(key) ?? { entry, words: new Set<string>() };
    byKey.set(key, known);
    for (const word of wordsOf(entry)) if (word !== null) known.words.add(word);
  }
  return [...byKey.values()].map(({ entry, words }) => ({ entry, words: [...words] }));
}

function rolesText(words: string[]): string | null {
  return words.slice(0, MAX_ROLES).join(', ') || null;
}

/** Newest first, and the ones without a date last. */
function toCredits<T extends RawTitle>(
  entries: T[] | null | undefined,
  wordOf: (entry: T) => string | null,
): TmdbCredit[] {
  return merged(entries ?? [], (raw) => `${raw.media_type} ${raw.id}`, (raw) => [wordOf(raw)])
    .flatMap(({ entry, words }) => {
      const title = toTitle(entry, typeOf(entry));
      return title === null ? [] : [{ ...title, role: rolesText(words) }];
    })
    .sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''));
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

function castOf(raw: RawDetail, type: DiscoverTitleType): DiscoverCastDto[] {
  const cast =
    type === 'movie'
      ? (raw.credits?.cast ?? []).map((person) => ({ ...person, roles: [person] }))
      : (raw.aggregate_credits?.cast ?? []);
  return merged(
    cast,
    ({ id }) => id,
    ({ roles }) => (roles ?? []).map(({ character }) => character),
  ).map(({ entry, words }) => ({ ...toPerson(entry), character: rolesText(words) }));
}

function crewOf(raw: RawDetail, type: DiscoverTitleType): DiscoverCreditsDto['crew'] {
  const crew =
    type === 'movie'
      ? (raw.credits?.crew ?? []).map((person) => ({ ...person, jobs: [person] }))
      : (raw.aggregate_credits?.crew ?? []);
  const named = crew.flatMap(({ department, ...person }) =>
    department === null ? [] : [{ ...person, department }],
  );
  const departments = [...new Set(named.map(({ department }) => department))];
  const place = (department: string) => {
    const index = FIRST_DEPARTMENTS.indexOf(department);
    return index === -1 ? FIRST_DEPARTMENTS.length : index;
  };
  return departments
    .sort((a, b) => place(a) - place(b))
    .map((department) => ({
      department,
      people: merged(
        named.filter((person) => person.department === department),
        ({ id }) => id,
        ({ jobs }) => (jobs ?? []).map(({ job }) => job),
      ).map(({ entry, words }) => ({ ...toPerson(entry), jobs: words })),
    }));
}

/** The specials come last, as in the library. */
function seasonsOf(raw: RawDetail): TmdbTitleDetail['seasons'] {
  const seasons = (raw.seasons ?? []).map(({ season_number, episode_count }) => ({
    seasonNumber: season_number,
    episodeCount: episode_count,
  }));
  return [
    ...seasons.filter(({ seasonNumber }) => seasonNumber > 0),
    ...seasons.filter(({ seasonNumber }) => seasonNumber === 0),
  ];
}

export function createDiscoverProvider(transport: TmdbTransport): DiscoverProvider {
  async function list(
    path: readonly string[],
    type: DiscoverTitleType | null,
    query: Record<string, string | number>,
  ): Promise<TmdbBrowsePage> {
    const body = await transport.getJson(path, pageSchema, query);
    return {
      page: body.page,
      totalPages: Math.min(body.total_pages, DISCOVER_MAX_PAGE),
      totalTitles: body.total_results,
      titles: toTitles(body.results, type),
    };
  }

  /** The same request for the pop-up and for the credits, so that the transport's cache has it. */
  async function detail(type: DiscoverTitleType, tmdbId: number) {
    const credits = type === 'movie' ? 'credits' : 'aggregate_credits';
    const dates = type === 'movie' ? ',release_dates' : '';
    const raw = await transport.getJson([tmdbType(type), tmdbId], detailSchema, {
      append_to_response: `${credits},videos,recommendations,similar,keywords${dates}`,
    });
    const title = toTitle(raw, type);
    return title && { raw, title };
  }

  async function searchPage(kind: string, query: string, page: number) {
    const body = await transport.getJson(['search', kind], searchSchema, {
      query,
      include_adult: 'false',
      page,
    });
    return { ...body, totalPages: Math.min(body.total_pages, DISCOVER_MAX_PAGE) };
  }

  const people = (results: unknown[]) =>
    listOf(foundPersonSchema)
      .parse(results)
      .filter(({ adult }) => adult !== true)
      .map(toFoundPerson);

  return {
    trending: (type, page) =>
      list(['trending', type ? tmdbType(type) : 'all', 'week'], type, { page }),

    // TMDB's own lists differ from this: "upcoming" has movies that are out
    // already, and "on the air" has series that started long ago.
    async upcoming(type, { from, to, region }, languages, page) {
      const date = type === 'movie' ? 'release_date' : 'first_air_date';
      const found = await list(['discover', tmdbType(type)], type, {
        [`${date}.gte`]: from,
        [`${date}.lte`]: to,
        ...(type === 'movie' && { region, with_release_type: RELEASE_TYPES.join('|') }),
        ...languageFilter(languages),
        sort_by: 'popularity.desc',
        include_adult: 'false',
        page,
      });
      // A movie that ran in cinemas matches again when it comes out digitally,
      // but it has the date of the cinemas then.
      const titles = found.titles.filter(({ releaseDate }) => releaseDate === null || releaseDate >= from);
      return { ...found, titles };
    },

    browse: (type, filters, settings, page) =>
      list(['discover', tmdbType(type)], type, {
        ...browseQuery(type, filters, settings),
        include_adult: 'false',
        page,
      }),

    async services(type, region) {
      const body = await transport.getJson(['watch', 'providers', tmdbType(type)], servicesSchema, {
        watch_region: region,
      });
      return body.results
        .map(({ provider_id, provider_name, display_priority, display_priorities }) => ({
          id: provider_id,
          name: provider_name,
          place:
            new Map(Object.entries(display_priorities ?? {})).get(region) ??
            display_priority ??
            Number.MAX_SAFE_INTEGER,
        }))
        .sort((a, b) => a.place - b.place || a.name.localeCompare(b.name));
    },

    async ratings(region) {
      const { certifications } = await transport.getJson(
        ['certification', 'movie', 'list'],
        ratingsSchema,
      );
      return (new Map(Object.entries(certifications)).get(region) ?? [])
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .map(({ certification }) => certification);
    },

    async searchNames(kind, query) {
      const body = await transport.getJson(
        ['search', NAMED_PATHS[kind]],
        z.object({ results: listOf(genreSchema) }),
        { query, page: 1 },
      );
      return body.results;
    },

    named: (kind, tmdbId) => transport.getJson([NAMED_PATHS[kind], tmdbId], genreSchema),

    async search(type, query, page) {
      if (type !== null) {
        // Only the search of everything mixes titles with people.
        const [titles, found] = await Promise.all([
          searchPage(tmdbType(type), query, page),
          // The titles are what was searched for: they don't fail along with the people.
          searchPage('person', query, page).catch((error: unknown) => {
            if (error instanceof TmdbError) return null;
            throw error;
          }),
        ]);
        return {
          page: titles.page,
          totalPages: titles.totalPages,
          titles: toTitles(listOf(titleSchema).parse(titles.results), type),
          people: people(found?.results ?? []),
        };
      }
      const found = await searchPage('multi', query, page);
      const isPerson = (entry: unknown) =>
        (entry as { media_type?: unknown } | null)?.media_type === 'person';
      return {
        page: found.page,
        totalPages: found.totalPages,
        titles: toTitles(listOf(titleSchema).parse(found.results), null),
        people: people(found.results.filter(isPerson)),
      };
    },

    async findById(types, { source, id }) {
      if (source === 'tmdb') {
        const tmdbId = Number(id);
        if (tmdbId < 1 || tmdbId > MAX_TMDB_ID) return [];
        const found = await Promise.all(
          types.map((type) =>
            detail(type, tmdbId).catch((error: unknown) => {
              if (error instanceof TmdbError && error.reason === 'not_found') return null;
              throw error;
            }),
          ),
        );
        return found.flatMap((one) => (one ? [one.title] : []));
      }
      // IMDb fills its numbers up to seven digits.
      const externalId = source === 'imdb' ? `tt${id.padStart(7, '0')}` : id;
      const body = await transport.getJson(['find', externalId], findSchema, {
        external_source: `${source}_id`,
      });
      return types.flatMap((type) =>
        toTitles((type === 'movie' ? body.movie_results : body.tv_results) ?? [], type),
      );
    },

    async genres(type) {
      const body = await transport.getJson(
        ['genre', tmdbType(type), 'list'],
        z.object({ genres: listOf(genreSchema) }),
      );
      return body.genres;
    },

    async title(type, tmdbId, { region, today }) {
      const found = await detail(type, tmdbId);
      if (found === null) return null;
      const { raw, title } = found;
      const regional = regionalDate(raw, region);
      // One that is out everywhere keeps its first date: a classic is as old as
      // that, however late it came to the region.
      const isComing = [regional, title.releaseDate].some((date) => date !== null && date > today);
      const makers =
        type === 'movie'
          ? (raw.credits?.crew ?? []).filter(({ job }) => job === 'Director')
          : (raw.created_by ?? []);
      const recommendations = toTitles(raw.recommendations?.results ?? [], type).slice(
        0,
        MAX_RECOMMENDATIONS,
      );
      const recommended = new Set(recommendations.map((other) => other.tmdbId));
      return {
        ...title,
        releaseDate: isComing ? (regional ?? title.releaseDate) : title.releaseDate,
        genres: raw.genres ?? [],
        // TMDB says 0 while a movie's length is unknown.
        runtimeMinutes: type === 'movie' ? raw.runtime || null : null,
        seasonCount: type === 'series' ? raw.number_of_seasons : null,
        makers: makers.map(toPerson),
        cast: castOf(raw, type).slice(0, MAX_CAST),
        trailerUrl: trailerUrl(raw.videos),
        collection:
          type === 'movie' && raw.belongs_to_collection
            ? { tmdbId: raw.belongs_to_collection.id, name: raw.belongs_to_collection.name }
            : null,
        seasons: type === 'series' ? seasonsOf(raw) : [],
        studios: raw.production_companies ?? [],
        networks: raw.networks ?? [],
        keywords: raw.keywords?.keywords ?? raw.keywords?.results ?? [],
        recommendations,
        similar: toTitles(raw.similar?.results ?? [], type)
          .filter((other) => !recommended.has(other.tmdbId))
          .slice(0, MAX_RECOMMENDATIONS),
      };
    },

    async credits(type, tmdbId) {
      const found = await detail(type, tmdbId);
      return (
        found && {
          title: found.title,
          creators: type === 'series' ? (found.raw.created_by ?? []).map(toPerson) : [],
          cast: castOf(found.raw, type),
          crew: crewOf(found.raw, type),
        }
      );
    },

    async season(tmdbId, seasonNumber) {
      // A season doesn't say whether its series is an adult one.
      if ((await detail('series', tmdbId)) === null) return null;
      const body = await transport.getJson(['tv', tmdbId, 'season', seasonNumber], seasonSchema);
      return {
        episodes: (body.episodes ?? []).map(({ episode_number, name, air_date }) => ({
          episodeNumber: episode_number,
          title: name,
          airDate: toDate(air_date),
        })),
      };
    },

    async person(tmdbId) {
      const raw = await transport.getJson(['person', tmdbId], personDetailSchema, {
        append_to_response: 'combined_credits',
      });
      return {
        ...toFoundPerson(raw),
        photoUrl: raw.profile_path && `${LARGE_PHOTO_BASE}${raw.profile_path}`,
        biography: raw.biography,
        birthday: toDate(raw.birthday),
        deathday: toDate(raw.deathday),
        acting: toCredits(raw.combined_credits?.cast, ({ character }) => character),
        crew: toCredits(raw.combined_credits?.crew, ({ job }) => job),
      };
    },

    async collection(tmdbId) {
      const raw = await transport.getJson(['collection', tmdbId], collectionSchema);
      return {
        tmdbId: raw.id,
        name: raw.name,
        overview: raw.overview,
        titles: toTitles(raw.parts ?? [], 'movie').sort((a, b) =>
          (a.releaseDate ?? '9').localeCompare(b.releaseDate ?? '9'),
        ),
      };
    },
  };
}
