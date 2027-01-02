import type {
  HomeContinueDto,
  HomeFeaturedDto,
  HomeResponseDto,
  HomeRowId,
} from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import type { Logger } from '../lib/logger.js';
import type { ModuleRegistry } from '../modules/registry.js';
import type { ModuleVisibilityStore } from '../modules/visibility.js';
import type { ProgressService } from '../progress/service.js';
import type { FeaturedTitle, HomeEntry, HomeStore } from './store.js';

/** The rows in the order they are shown, and the module each belongs to. */
const ROWS = [
  { id: 'recent-series', moduleId: 'tv', load: 'recentSeries' },
  { id: 'recent-movies', moduleId: 'movies', load: 'recentMovies' },
  { id: 'recent-albums', moduleId: 'music', load: 'recentAlbums' },
  { id: 'recent-books', moduleId: 'books', load: 'recentBooks' },
] as const satisfies { id: HomeRowId; moduleId: string; load: keyof HomeStore }[];

/** Audiobooks join when they have a page to open (#413). */
const CONTINUE_TYPES = ['series', 'movie', 'book'] as const;

/** Enough to scroll through on a wide screen; the library pages have the rest. */
const ROW_LENGTH = 20;

export interface HomeServiceDeps {
  store: HomeStore;
  registry: Pick<ModuleRegistry, 'list'>;
  visibility: Pick<ModuleVisibilityStore, 'getHidden'>;
  progress: Pick<ProgressService, 'toContinue' | 'lookUp'>;
  /** The ids of the titles a user is not interested in (#607). */
  notInterested(userId: string): Promise<ReadonlySet<string>>;
  logger: Pick<Logger, 'error'>;
}

export interface HomeService {
  /** Only an admin is told that a media folder is missing: only they can add one. */
  home(session: SessionData): Promise<HomeResponseDto>;
}

/**
 * The newest title that has a backdrop. It is looked for among the titles in
 * the rows: finding an older one would mean reading the whole library when
 * nothing in it has a backdrop. What the user is not interested in stays in
 * its row, but is never featured (#607).
 */
function pickFeatured(
  entries: HomeEntry[],
  notInterested: ReadonlySet<string>,
): FeaturedTitle | null {
  let newest: HomeEntry | null = null;
  for (const entry of entries) {
    if (entry.featured === null || notInterested.has(entry.featured.id)) continue;
    if (newest === null || entry.addedAt > newest.addedAt) newest = entry;
  }
  return newest?.featured ?? null;
}

export function createHomeService(deps: HomeServiceDeps): HomeService {
  async function toContinue(session: SessionData): Promise<HomeContinueDto> {
    try {
      return { failed: false, ...(await deps.progress.toContinue(ROW_LENGTH, session, CONTINUE_TYPES)) };
    } catch (error) {
      deps.logger.error({ err: error, row: 'continue' }, 'could not load a Home row');
      return { failed: true, items: [] };
    }
  }

  /** The first title to go on with that has a backdrop (#614). */
  async function featuredToContinue({ items }: HomeContinueDto): Promise<HomeFeaturedDto | null> {
    for (const { title, canPlay, ...play } of items) {
      if ((title.kind !== 'series' && title.kind !== 'movie') || title.artworkUrl === null) continue;
      const featured = await deps.store.featured(title.kind, title.id);
      if (featured !== null) return { ...featured, play: canPlay ? play : null };
    }
    return null;
  }

  async function withPlay(
    featured: FeaturedTitle | null,
    session: SessionData,
  ): Promise<HomeFeaturedDto | null> {
    if (featured === null) return null;
    const { kind: type, id } = featured;
    const [found] = (await deps.progress.lookUp([{ type, id }], session)).titles;
    if (!found?.canPlay) return { ...featured, play: null };
    const { positionMs, durationMs, place, progress, played, episode } = found;
    return { ...featured, play: { positionMs, durationMs, place, progress, played, episode } };
  }

  /** Like a row, neither of the two may take the page down when it fails. */
  async function feature(
    continued: HomeContinueDto,
    newest: FeaturedTitle | null,
    session: SessionData,
  ): Promise<HomeFeaturedDto | null> {
    try {
      const started = await featuredToContinue(continued);
      if (started !== null) return started;
    } catch (error) {
      deps.logger.error({ err: error }, 'could not load the title to go on with for Home');
    }
    try {
      return await withPlay(newest, session);
    } catch (error) {
      deps.logger.error({ err: error }, 'could not load what plays of the featured title');
      return newest && { ...newest, play: null };
    }
  }

  return {
    async home(session) {
      const isAdmin = session.role === 'admin';
      const [hidden, notInterested, continued] = await Promise.all([
        deps.visibility.getHidden(),
        deps.notInterested(session.userId),
        toContinue(session),
      ]);
      const shown = new Set(
        deps.registry
          .list()
          .map((mod) => mod.id)
          .filter((id) => !hidden.includes(id)),
      );
      const rows = await Promise.all(
        ROWS.filter((row) => shown.has(row.moduleId)).map(async ({ id, load }) => {
          try {
            // eslint-disable-next-line security/detect-object-injection -- `load` is one of the four method names in ROWS
            return { id, failed: false, entries: await deps.store[load](ROW_LENGTH) };
          } catch (error) {
            // One broken row must not take the page down.
            deps.logger.error({ err: error, row: id }, 'could not load a Home row');
            return { id, failed: true, entries: [] };
          }
        }),
      );
      const filled = rows.filter((row) => row.failed || row.entries.length > 0);
      const newest = pickFeatured(
        rows.flatMap((row) => row.entries),
        notInterested,
      );
      return {
        featured: await feature(continued, newest, session),
        continue: continued,
        rows: filled.map((row) => ({
          id: row.id,
          failed: row.failed,
          items: row.entries.map((entry) => entry.title),
        })),
        needsMediaFolder: isAdmin && filled.length === 0 && !(await deps.store.hasRootFolder()),
      };
    },
  };
}
