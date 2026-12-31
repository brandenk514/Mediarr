import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { MediarrModule, ModuleContext } from '@mediarr/module-api';
import {
  ALBUM_PROVIDER_ID,
  BOOK_PROVIDER_ID,
  DEFAULT_DISCOVER_SETTINGS,
  DISCOVER_BROWSE_DTO,
  DISCOVER_COLLECTION_DTO,
  DISCOVER_CREATOR_DETAIL_DTO,
  DISCOVER_CREDITS_DTO,
  DISCOVER_EPISODES_DTO,
  DISCOVER_FILTERS,
  DISCOVER_GENRES_DTO,
  DISCOVER_MAX_PAGE,
  DISCOVER_NAMED_DTO,
  DISCOVER_NAMES_DTO,
  DISCOVER_PAGE_DTO,
  DISCOVER_PERSON_DETAIL_DTO,
  DISCOVER_RATINGS_DTO,
  DISCOVER_SEARCH_DTO,
  DISCOVER_SEARCH_MAX_LENGTH,
  DISCOVER_SERVICES_DTO,
  DISCOVER_TITLE_DETAIL_DTO,
  DISCOVER_TITLE_TYPE,
  DISCOVER_WORK_DTO,
  DISCOVER_WORK_SEARCH_DTO,
  DISCOVER_WORK_TYPE,
  ERROR_RESPONSE,
  parseTitleIdSearch,
  unfitFilters,
  type DiscoverSettings,
  type DiscoverTitleDto,
  type DiscoverTitleType,
  type DiscoverWorkDto,
  type DiscoverWorkType,
} from '@mediarr/shared';
import { BooksMetadataError } from '@mediarr/module-books';
import { MusicMetadataError } from '@mediarr/module-music';
import { TmdbError, type TmdbErrorReason, type TmdbTransport } from '@mediarr/tmdb';
import { createLibraryStatusStore, type LibraryStatusStore } from './library-status.js';
import {
  createDiscoverProvider,
  MAX_TMDB_ID,
  type DiscoverProvider,
  type TmdbBrowsePage,
  type TmdbPage,
  type TmdbSearch,
  type TmdbTitle,
} from './tmdb.js';
import { createWorkStatusStore, type WorkStatusStore } from './work-status.js';
import type { Work, WorkCatalogs } from './works.js';

export {
  createLibraryStatusStore,
  type LibraryStatus,
  type LibraryStatusStore,
} from './library-status.js';
export { createWorkStatusStore, type WorkRef, type WorkStatusStore } from './work-status.js';
export { createWorkCatalogs, type Work, type WorkCatalog, type WorkCatalogs } from './works.js';

export interface DiscoverModuleOptions {
  /** The process's TMDB transport (#340); without one its routes answer 503. */
  transport?: TmdbTransport;
  /** Where albums and books are looked up (#616); needs no key. */
  works?: WorkCatalogs;
  /** The ids of the hidden modules (#166); titles of a hidden one are left out. */
  hiddenModules?: () => Promise<readonly string[]>;
  /** What to show to the user of this request (#522); without it, the defaults. */
  settings?: (req: Request) => Promise<DiscoverSettings>;
  /** Test seam: use this instead of reading ctx.db. */
  statusStore?: LibraryStatusStore;
  workStatusStore?: WorkStatusStore;
  now?: () => Date;
}

const STATUS_BY_REASON: Record<TmdbErrorReason, number> = {
  not_found: 404,
  rate_limited: 429,
  unauthorized: 502,
  upstream: 502,
  timeout: 502,
  unreachable: 502,
  invalid_response: 502,
};

const COMING_SOON_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const TMDB_ID = z.coerce.number().int().positive().max(MAX_TMDB_ID);
const PAGE = z.coerce.number().int().min(1).max(DISCOVER_MAX_PAGE).default(1);
/** Instead of the setting, for this list. */
const HIDE_IN_LIBRARY = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true')
  .optional();
const LIST_QUERY = z.object({ page: PAGE, hideInLibrary: HIDE_IN_LIBRARY });
const MIXED_QUERY = LIST_QUERY.extend({ type: DISCOVER_TITLE_TYPE.optional() });
const TYPE_QUERY = z.object({ type: DISCOVER_TITLE_TYPE });
/** What a list is called with, and the filters (#523), which the web app reads the same way. */
const BROWSE_QUERY = LIST_QUERY.extend(TYPE_QUERY.shape).and(
  DISCOVER_FILTERS.transform((filters) => ({ filters })),
);
const SEARCH_QUERY = z.object({ q: z.string().trim().min(1).max(DISCOVER_SEARCH_MAX_LENGTH), page: PAGE });
const NAME_QUERY = SEARCH_QUERY.pick({ q: true });
const TITLE_PARAMS = z.object({ type: DISCOVER_TITLE_TYPE, tmdbId: TMDB_ID });
const ID_PARAMS = z.object({ tmdbId: TMDB_ID });
const WORK_TYPE_PARAMS = z.object({ type: DISCOVER_WORK_TYPE });
const WORK_PARAMS = z.discriminatedUnion('type', [
  z.object({ type: z.literal('album'), id: ALBUM_PROVIDER_ID }),
  z.object({ type: z.literal('book'), id: BOOK_PROVIDER_ID }),
]);
const CREATOR_PARAMS = z.discriminatedUnion('type', [
  z.object({ type: z.literal('album'), id: ALBUM_PROVIDER_ID }),
  z.object({ type: z.literal('book'), id: z.string().regex(/^OL\d{1,15}A$/) }),
]);
const SEASON_PARAMS = z.object({
  tmdbId: TMDB_ID,
  // Only digits: "" and " " would count as 0, the specials.
  seasonNumber: z.string().regex(/^\d{1,4}$/).transform(Number),
});

const NO_TITLES: TmdbBrowsePage = { page: 1, totalPages: 0, totalTitles: 0, titles: [] };

class InvalidInput extends Error {}

type Hiding = Pick<DiscoverSettings, 'hideInLibrary' | 'hideRequested'>;

function isHidden({ status, libraryId }: DiscoverTitleDto, hiding: Hiding): boolean {
  if (libraryId !== null && hiding.hideInLibrary) return true;
  // An approved request is a title of the library that has no file yet.
  const isAwaited = status === 'requested' || status === 'missing' || status === 'not_released';
  return isAwaited && hiding.hideRequested;
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new InvalidInput();
  return parsed.data;
}

/** Discover (#341): titles from TMDB, each with whether it is in the library. */
export function createDiscoverModule(options: DiscoverModuleOptions = {}): MediarrModule {
  const { transport } = options;
  const provider = transport ? createDiscoverProvider(transport) : null;
  const now = options.now ?? (() => new Date());

  /** The asked-for types, both without one, less those of a hidden module. */
  async function shownTypes(type?: DiscoverTitleType): Promise<DiscoverTitleType[]> {
    const hidden = (await options.hiddenModules?.()) ?? [];
    return (type ? [type] : DISCOVER_TITLE_TYPE.options).filter(
      (shown) => !hidden.includes(shown === 'movie' ? 'movies' : 'tv'),
    );
  }

  /** One list of the types that are shown: null asks TMDB for both at once. */
  async function mixed(
    type: DiscoverTitleType | undefined,
    load: (type: DiscoverTitleType | null) => Promise<TmdbPage>,
  ): Promise<TmdbPage> {
    const types = await shownTypes(type);
    if (types.length === 0) return NO_TITLES;
    return load(types.length === 1 ? types[0]! : null);
  }

  return {
    descriptor: {
      id: 'discover',
      name: 'Discover',
      description:
        'Movies and series from TMDB, albums from MusicBrainz and books from Open Library, and whether they are in the library.',
    },
    createRouter(ctx: ModuleContext): Router {
      const router = Router();
      const library = options.statusStore ?? createLibraryStatusStore(ctx.db);

      /** One query for each type on the page. */
      async function withStatus<T extends TmdbTitle>(titles: T[]): Promise<(T & DiscoverTitleDto)[]> {
        const idsOf = (type: DiscoverTitleType) => [
          ...new Set(titles.filter((title) => title.type === type).map(({ tmdbId }) => tmdbId)),
        ];
        const at = now();
        const [movie, series] = await Promise.all([
          library.statuses('movie', idsOf('movie'), at),
          library.statuses('series', idsOf('series'), at),
        ]);
        return titles.map((title) => ({
          ...title,
          ...((title.type === 'movie' ? movie : series).get(title.tmdbId) ?? {
            status: 'not_in_library' as const,
            libraryId: null,
          }),
        }));
      }

      function getFrom<P>(
        path: string,
        source: P | null,
        answer: (source: P, req: Request, signal: AbortSignal) => Promise<unknown>,
      ): void {
        router.get(path, async (req: Request, res: Response) => {
          const fail = (status: number, error: string) =>
            res.status(status).json(ERROR_RESPONSE.parse({ error }));
          if (source === null) {
            fail(503, 'provider_not_configured');
            return;
          }
          // The browser gives up a search when the text changes.
          const gone = new AbortController();
          res.once('close', () => gone.abort());
          try {
            res.json(await answer(source, req, gone.signal));
          } catch (error) {
            if (gone.signal.aborted && error instanceof Error && error.name === 'AbortError') return;
            if (error instanceof InvalidInput) {
              fail(400, 'invalid_query');
            } else if (
              error instanceof TmdbError ||
              error instanceof MusicMetadataError ||
              error instanceof BooksMetadataError
            ) {
              fail(STATUS_BY_REASON[error.reason], error.reason);
            } else {
              throw error;
            }
          }
        });
      }

      const get = (
        path: string,
        answer: (provider: DiscoverProvider, req: Request) => Promise<unknown>,
      ) => getFrom(path, provider, answer);

      /** `hideInLibrary` is what this list was asked for, instead of the setting. */
      async function settingsOf(req: Request, hideInLibrary?: boolean): Promise<DiscoverSettings> {
        const settings = (await options.settings?.(req)) ?? DEFAULT_DISCOVER_SETTINGS;
        return { ...settings, hideInLibrary: hideInLibrary ?? settings.hideInLibrary };
      }

      /**
       * One page of a list, without what is hidden (#522). It keeps its number
       * and the number of pages: a short or empty page is not the end.
       */
      async function pageOf(page: TmdbPage, hiding: Hiding) {
        const titles = await withStatus(page.titles);
        return DISCOVER_PAGE_DTO.parse({
          ...page,
          titles: titles.filter((title) => !isHidden(title, hiding)),
        });
      }

      get('/trending', async (tmdb, req) => {
        const { type, page, hideInLibrary } = parse(MIXED_QUERY, req.query);
        const settings = await settingsOf(req, hideInLibrary);
        const { languages } = settings;
        const found = await mixed(type, (shown) => tmdb.trending(shown, page));
        // TMDB can filter every list by language but this one.
        const titles = found.titles.filter(
          ({ originalLanguage }) =>
            languages.length === 0 || languages.includes(originalLanguage ?? ''),
        );
        return pageOf({ ...found, titles }, settings);
      });

      /** The date so many days from today. */
      const day = (days: number) =>
        new Date(now().getTime() + days * DAY_MS).toISOString().slice(0, 10);

      // Soonest first within a page; which titles are on it goes by popularity.
      get('/upcoming', async (tmdb, req) => {
        const { type, page, hideInLibrary } = parse(MIXED_QUERY, req.query);
        const settings = await settingsOf(req, hideInLibrary);
        const range = { from: day(1), to: day(COMING_SOON_DAYS), region: settings.releaseRegion };
        const pages = await Promise.all(
          (await shownTypes(type)).map((shown) =>
            tmdb.upcoming(shown, range, settings.languages, page),
          ),
        );
        return pageOf(
          {
            page,
            totalPages: Math.max(0, ...pages.map(({ totalPages }) => totalPages)),
            titles: pages
              .flatMap(({ titles }) => titles)
              .sort((a, b) => (a.releaseDate ?? '9').localeCompare(b.releaseDate ?? '9')),
          },
          settings,
        );
      });

      // The titles that match all filters (#523); without any, the most popular ones.
      get('/browse', async (tmdb, req) => {
        const { type, page, hideInLibrary, filters } = parse(BROWSE_QUERY, req.query);
        if (unfitFilters(type, filters).length > 0) throw new InvalidInput();
        const settings = await settingsOf(req, hideInLibrary);
        const isShown = (await shownTypes(type)).length > 0;
        if (isShown && filters.rating !== undefined) {
          // TMDB would answer an unknown one with an empty list.
          const known = await tmdb.ratings(settings.releaseRegion);
          if (!known.includes(filters.rating)) throw new InvalidInput();
        }
        const found = isShown
          ? await tmdb.browse(type, filters, { ...settings, today: day(0) }, page)
          : NO_TITLES;
        return DISCOVER_BROWSE_DTO.parse({
          ...(await pageOf(found, settings)),
          totalTitles: found.totalTitles,
        });
      });

      // What the filters can be set to, besides the genres.
      get('/services', async (tmdb, req) => {
        const { type } = parse(TYPE_QUERY, req.query);
        const { streamingRegion: region } = await settingsOf(req);
        return DISCOVER_SERVICES_DTO.parse({ region, services: await tmdb.services(type, region) });
      });

      get('/ratings', async (tmdb, req) => {
        const { releaseRegion: region } = await settingsOf(req);
        return DISCOVER_RATINGS_DTO.parse({ region, ratings: await tmdb.ratings(region) });
      });

      for (const [path, kind] of [['/keywords', 'keyword'], ['/studios', 'studio']] as const) {
        get(path, async (tmdb, req) => {
          const { q } = parse(NAME_QUERY, req.query);
          return DISCOVER_NAMES_DTO.parse({ items: await tmdb.searchNames(kind, q) });
        });
      }

      // The name for an id in the address of a page.
      for (const [path, kind] of [
        ['/keywords/:tmdbId', 'keyword'],
        ['/studios/:tmdbId', 'studio'],
        ['/networks/:tmdbId', 'network'],
      ] as const) {
        get(path, async (tmdb, req) => {
          const { tmdbId } = parse(ID_PARAMS, req.params);
          return DISCOVER_NAMED_DTO.parse(await tmdb.named(kind, tmdbId));
        });
      }

      // Nothing is hidden here: someone who looks for a title by name should find it.
      get('/search', async (tmdb, req) => {
        const { q, page } = parse(SEARCH_QUERY, req.query);
        const types = await shownTypes();
        const byId = parseTitleIdSearch(q);
        async function search(): Promise<TmdbSearch> {
          if (types.length === 0) return { ...NO_TITLES, people: [] };
          if (byId === null) return tmdb.search(types.length === 1 ? types[0]! : null, q, page);
          return { page: 1, totalPages: 1, titles: await tmdb.findById(types, byId), people: [] };
        }
        const found = await search();
        return DISCOVER_SEARCH_DTO.parse({ ...found, titles: await withStatus(found.titles) });
      });

      get('/genres', async (tmdb) => {
        const types = await shownTypes();
        const genresOf = async (type: DiscoverTitleType) =>
          types.includes(type) ? tmdb.genres(type) : [];
        const [movie, series] = await Promise.all([genresOf('movie'), genresOf('series')]);
        return DISCOVER_GENRES_DTO.parse({ movie, series });
      });

      /** Answers "not found" for a title of a hidden module too, without asking TMDB. */
      async function shownTitle<T>(
        type: DiscoverTitleType,
        load: () => Promise<T | null>,
      ): Promise<T> {
        const found = (await shownTypes(type)).length > 0 ? await load() : null;
        if (found === null) throw new TmdbError('not_found');
        return found;
      }

      get('/titles/:type/:tmdbId', async (tmdb, req) => {
        const { type, tmdbId } = parse(TITLE_PARAMS, req.params);
        const { releaseRegion: region } = await settingsOf(req);
        const found = await shownTitle(type, () => tmdb.title(type, tmdbId, { region, today: day(0) }));
        const { recommendations, similar } = found;
        const [title, ...others] = await withStatus([found, ...recommendations, ...similar]);
        return DISCOVER_TITLE_DETAIL_DTO.parse({
          ...title,
          recommendations: others.slice(0, recommendations.length),
          similar: others.slice(recommendations.length),
        });
      });

      get('/titles/:type/:tmdbId/credits', async (tmdb, req) => {
        const { type, tmdbId } = parse(TITLE_PARAMS, req.params);
        const found = await shownTitle(type, () => tmdb.credits(type, tmdbId));
        const [title] = await withStatus([found.title]);
        return DISCOVER_CREDITS_DTO.parse({ ...found, title });
      });

      get('/titles/series/:tmdbId/seasons/:seasonNumber', async (tmdb, req) => {
        const { tmdbId, seasonNumber } = parse(SEASON_PARAMS, req.params);
        return DISCOVER_EPISODES_DTO.parse(
          await shownTitle('series', () => tmdb.season(tmdbId, seasonNumber)),
        );
      });

      // Movies and series, in front of the camera or behind it.
      get('/people/:tmdbId', async (tmdb, req) => {
        const { tmdbId } = parse(ID_PARAMS, req.params);
        const types = await shownTypes();
        if (types.length === 0) throw new TmdbError('not_found');
        const person = await tmdb.person(tmdbId);
        const isShown = ({ type }: TmdbTitle) => types.includes(type);
        const acting = person.acting.filter(isShown);
        const credits = await withStatus([...acting, ...person.crew.filter(isShown)]);
        return DISCOVER_PERSON_DETAIL_DTO.parse({
          ...person,
          acting: credits.slice(0, acting.length),
          crew: credits.slice(acting.length),
        });
      });

      // All its movies as TMDB lists them, unlike the library's `movie_collections` (#36).
      get('/collections/:tmdbId', async (tmdb, req) => {
        const { tmdbId } = parse(ID_PARAMS, req.params);
        const collection = await shownTitle('movie', () => tmdb.collection(tmdbId));
        return DISCOVER_COLLECTION_DTO.parse({
          ...collection,
          titles: await withStatus(collection.titles),
        });
      });

      const works = options.works ?? null;
      const workLibrary = options.workStatusStore ?? createWorkStatusStore(ctx.db);

      async function withWorkStatus(type: DiscoverWorkType, found: Work[]): Promise<DiscoverWorkDto[]> {
        const statuses = await workLibrary.statuses(type, found, now());
        return found.map((work) => ({
          ...work,
          ...(statuses.get(work.providerId) ?? { status: 'not_in_library', libraryId: null }),
        }));
      }

      const isWorkShown = async (type: DiscoverWorkType) =>
        !((await options.hiddenModules?.()) ?? []).includes(type === 'album' ? 'music' : 'books');

      /** As for the titles: "not found" in a hidden module too, without asking anyone. */
      async function shownWork<T>(
        type: DiscoverWorkType,
        load: () => Promise<T | null>,
      ): Promise<T> {
        const found = (await isWorkShown(type)) ? await load() : null;
        if (found === null) throw new TmdbError('not_found');
        return found;
      }

      // Each type on its own (#616): both providers take their time, and one
      // that is down must not hold up the other.
      getFrom('/works/:type/search', works, async (catalogs, req, signal) => {
        const { type } = parse(WORK_TYPE_PARAMS, req.params);
        const { q } = parse(NAME_QUERY, req.query);
        const found = (await isWorkShown(type))
          ? await catalogs[type].search(q, signal)
          : { works: [], creators: [] };
        return DISCOVER_WORK_SEARCH_DTO.parse({
          ...found,
          works: await withWorkStatus(type, found.works),
        });
      });

      getFrom('/works/:type/:id', works, async (catalogs, req) => {
        const { type, id } = parse(WORK_PARAMS, req.params);
        const found = await shownWork(type, () => catalogs[type].find(id));
        const [work] = await withWorkStatus(type, [found]);
        return DISCOVER_WORK_DTO.parse(work);
      });

      // The artist of the albums, or the author of the books.
      getFrom('/works/:type/creators/:id', works, async (catalogs, req) => {
        const { type, id } = parse(CREATOR_PARAMS, req.params);
        const found = await shownWork(type, () => catalogs[type].creator(id));
        return DISCOVER_CREATOR_DETAIL_DTO.parse({
          ...found,
          works: await withWorkStatus(type, found.works),
        });
      });

      return router;
    },
  };
}
