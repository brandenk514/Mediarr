import type { HomeFeaturedDto, HomeResponseDto, HomeRowId } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import type { ModuleRegistry } from '../modules/registry.js';
import type { ModuleVisibilityStore } from '../modules/visibility.js';
import type { HomeEntry, HomeStore } from './store.js';

/** The rows in the order they are shown, and the module each belongs to. */
const ROWS = [
  { id: 'recent-series', moduleId: 'tv', load: 'recentSeries' },
  { id: 'recent-movies', moduleId: 'movies', load: 'recentMovies' },
  { id: 'recent-albums', moduleId: 'music', load: 'recentAlbums' },
  { id: 'recent-books', moduleId: 'books', load: 'recentBooks' },
] as const satisfies { id: HomeRowId; moduleId: string; load: keyof HomeStore }[];

/** Enough to scroll through on a wide screen; the library pages have the rest. */
const ROW_LENGTH = 20;

export interface HomeServiceDeps {
  store: HomeStore;
  registry: Pick<ModuleRegistry, 'list'>;
  visibility: Pick<ModuleVisibilityStore, 'getHidden'>;
  /** The ids of the titles a user is not interested in (#607). */
  notInterested(userId: string): Promise<ReadonlySet<string>>;
  logger: Pick<Logger, 'error'>;
}

export interface HomeService {
  /** Only an admin is told that a media server is missing: only they can add one. */
  home(user: { userId: string; isAdmin: boolean }): Promise<HomeResponseDto>;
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
): HomeFeaturedDto | null {
  let newest: HomeEntry | null = null;
  for (const entry of entries) {
    if (entry.featured === null || notInterested.has(entry.featured.id)) continue;
    if (newest === null || entry.addedAt > newest.addedAt) newest = entry;
  }
  return newest?.featured ?? null;
}

export function createHomeService(deps: HomeServiceDeps): HomeService {
  return {
    async home({ userId, isAdmin }) {
      const [hidden, notInterested] = await Promise.all([
        deps.visibility.getHidden(),
        deps.notInterested(userId),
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
      return {
        featured: pickFeatured(
          rows.flatMap((row) => row.entries),
          notInterested,
        ),
        rows: filled.map((row) => ({
          id: row.id,
          failed: row.failed,
          items: row.entries.map((entry) => entry.title),
        })),
        needsMediaServer: isAdmin && filled.length === 0 && !(await deps.store.hasMediaServer()),
      };
    },
  };
}
