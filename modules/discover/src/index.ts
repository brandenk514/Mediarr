import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { MediarrModule, ModuleContext } from '@mediarr/module-api';
import {
  DISCOVER_GENRES_DTO,
  DISCOVER_MAX_PAGE,
  DISCOVER_PAGE_DTO,
  DISCOVER_TITLE_DETAIL_DTO,
  DISCOVER_TITLE_TYPE,
  ERROR_RESPONSE,
  type DiscoverTitleDto,
  type DiscoverTitleType,
} from '@mediarr/shared';
import { TmdbError, type TmdbErrorReason, type TmdbTransport } from '@mediarr/tmdb';
import { createLibraryStatusStore, type LibraryStatusStore } from './library-status.js';
import {
  createDiscoverProvider,
  type DiscoverProvider,
  type TmdbPage,
  type TmdbTitle,
} from './tmdb.js';

export {
  createLibraryStatusStore,
  type LibraryStatus,
  type LibraryStatusStore,
} from './library-status.js';

export interface DiscoverModuleOptions {
  /** The process's TMDB transport (#340); without one the routes answer 503. */
  transport?: TmdbTransport;
  /** The ids of the hidden modules (#166); titles of a hidden one are left out. */
  hiddenModules?: () => Promise<readonly string[]>;
  /** Test seam: use this instead of reading ctx.db. */
  statusStore?: LibraryStatusStore;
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

const TMDB_ID = z.coerce.number().int().positive().max(2_147_483_647);
const PAGE = z.coerce.number().int().min(1).max(DISCOVER_MAX_PAGE).default(1);
const MIXED_QUERY = z.object({ type: DISCOVER_TITLE_TYPE.optional(), page: PAGE });
const BROWSE_QUERY = z.object({ type: DISCOVER_TITLE_TYPE, genre: TMDB_ID.optional(), page: PAGE });
const SEARCH_QUERY = z.object({ q: z.string().trim().min(1).max(100), page: PAGE });
const TITLE_PARAMS = z.object({ type: DISCOVER_TITLE_TYPE, tmdbId: TMDB_ID });

const NO_TITLES: TmdbPage = { page: 1, totalPages: 0, titles: [] };

class InvalidInput extends Error {}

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
      description: 'Trending, popular and coming titles from TMDB, and whether they are in the library.',
    },
    createRouter(ctx: ModuleContext): Router {
      const router = Router();
      const library = options.statusStore ?? createLibraryStatusStore(ctx.db);

      /** One query for each type on the page. */
      async function withStatus(titles: TmdbTitle[]): Promise<DiscoverTitleDto[]> {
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

      function get(
        path: string,
        answer: (provider: DiscoverProvider, req: Request) => Promise<unknown>,
      ): void {
        router.get(path, async (req: Request, res: Response) => {
          const fail = (status: number, error: string) =>
            res.status(status).json(ERROR_RESPONSE.parse({ error }));
          if (provider === null) {
            fail(503, 'provider_not_configured');
            return;
          }
          try {
            res.json(await answer(provider, req));
          } catch (error) {
            if (error instanceof InvalidInput) {
              fail(400, 'invalid_query');
            } else if (error instanceof TmdbError) {
              fail(STATUS_BY_REASON[error.reason], error.reason);
            } else {
              throw error;
            }
          }
        });
      }

      const pageOf = async (page: TmdbPage) =>
        DISCOVER_PAGE_DTO.parse({ ...page, titles: await withStatus(page.titles) });

      get('/trending', async (tmdb, req) => {
        const { type, page } = parse(MIXED_QUERY, req.query);
        return pageOf(await mixed(type, (shown) => tmdb.trending(shown, page)));
      });

      // Soonest first within a page; which titles are on it goes by popularity.
      get('/upcoming', async (tmdb, req) => {
        const { type, page } = parse(MIXED_QUERY, req.query);
        const day = (days: number) =>
          new Date(now().getTime() + days * DAY_MS).toISOString().slice(0, 10);
        const pages = await Promise.all(
          (await shownTypes(type)).map((shown) =>
            tmdb.upcoming(shown, day(1), day(COMING_SOON_DAYS), page),
          ),
        );
        return pageOf({
          page,
          totalPages: Math.max(0, ...pages.map(({ totalPages }) => totalPages)),
          titles: pages
            .flatMap(({ titles }) => titles)
            .sort((a, b) => (a.releaseDate ?? '9').localeCompare(b.releaseDate ?? '9')),
        });
      });

      // The most popular titles, of one genre or of all.
      get('/browse', async (tmdb, req) => {
        const { type, genre, page } = parse(BROWSE_QUERY, req.query);
        return pageOf(await mixed(type, () => tmdb.browse(type, genre ?? null, page)));
      });

      get('/search', async (tmdb, req) => {
        const { q, page } = parse(SEARCH_QUERY, req.query);
        return pageOf(await mixed(undefined, (shown) => tmdb.search(shown, q, page)));
      });

      get('/genres', async (tmdb) => {
        const types = await shownTypes();
        const genresOf = async (type: DiscoverTitleType) =>
          types.includes(type) ? tmdb.genres(type) : [];
        const [movie, series] = await Promise.all([genresOf('movie'), genresOf('series')]);
        return DISCOVER_GENRES_DTO.parse({ movie, series });
      });

      get('/titles/:type/:tmdbId', async (tmdb, req) => {
        const { type, tmdbId } = parse(TITLE_PARAMS, req.params);
        const shown = (await shownTypes(type)).length > 0;
        const found = shown ? await tmdb.title(type, tmdbId) : null;
        if (found === null) throw new TmdbError('not_found');
        const [title, ...recommendations] = await withStatus([found, ...found.recommendations]);
        return DISCOVER_TITLE_DETAIL_DTO.parse({ ...found, ...title, recommendations });
      });

      return router;
    },
  };
}
