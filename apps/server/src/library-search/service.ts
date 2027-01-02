import type { LibrarySearchHit, SearchResponseDto, SearchTitleDto } from '@mediarr/shared';
import type { ModuleRegistry } from '../modules/registry.js';
import type { ModuleVisibilityStore } from '../modules/visibility.js';
import type { TitleRow, TitleStore } from '../titles/store.js';
import type { LibrarySearch, LibrarySearchModule } from './library-search.js';

// The modules the web search covers (#588): the four tracked media modules.
// The audiobooks wait for #413 to draw their pages — a search hit must route
// to a page, and today it would not (#411 review). The code for the kinds
// stays; they join the list with the pages. The MCP search keeps its own
// default list — audiobooks join it with #430.
const MODULES: LibrarySearchModule[] = ['tv', 'movies', 'music', 'books'];

/** Per kind of title. More than this is faster to narrow down by typing on. */
const LIMIT = 20;

export interface SearchServiceDeps {
  librarySearch: LibrarySearch;
  titles: TitleStore;
  registry: Pick<ModuleRegistry, 'list'>;
  visibility: Pick<ModuleVisibilityStore, 'getHidden'>;
}

export interface SearchService {
  search(query: string): Promise<SearchResponseDto>;
}

/** The ranks of matchRank, for hits that have left the database. */
function rank(title: string, query: string): number {
  const text = title.toLowerCase();
  const wanted = query.toLowerCase();
  if (text === wanted) return 0;
  return text.startsWith(wanted) ? 1 : 2;
}

/** The hits come one kind after the other; this puts the best of all kinds first. */
function byRank(hits: LibrarySearchHit[], query: string): LibrarySearchHit[] {
  return [0, 1, 2].flatMap((wanted) => hits.filter((hit) => rank(hit.title, query) === wanted));
}

export function createSearchService(deps: SearchServiceDeps): SearchService {
  /** The tiles of all hits, by id. */
  async function tiles(hits: LibrarySearchHit[]): Promise<Map<string, SearchTitleDto>> {
    const ids = (type: LibrarySearchHit['type']) =>
      hits.filter((hit) => hit.type === type).map((hit) => hit.id);
    const rows: TitleRow<SearchTitleDto['kind']>[][] = await Promise.all([
      deps.titles.series(ids('series')),
      deps.titles.movies(ids('movie')),
      deps.titles.artists(ids('artist')),
      deps.titles.albums(ids('album')),
      deps.titles.authors(ids('author')),
      deps.titles.books(ids('book')),
      deps.titles.audiobooks(ids('audiobook')),
      deps.titles.audiobookAuthors(ids('audiobookAuthor')),
      deps.titles.audiobookSeries(ids('audiobookSeries')),
    ]);
    return new Map(rows.flat().map(({ title }) => [title.id, title]));
  }

  return {
    async search(query) {
      const hidden = await deps.visibility.getHidden();
      const present = new Set(deps.registry.list().map((mod) => mod.id));
      const answers = await Promise.all(
        MODULES.filter((id) => present.has(id) && !hidden.includes(id)).map((module) =>
          deps.librarySearch.search({ query, module, limit: LIMIT }),
        ),
      );
      const hits = byRank(answers.flatMap((answer) => answer.results), query);
      const byId = await tiles(hits);
      return {
        results: hits.flatMap((hit) => {
          const tile = byId.get(hit.id);
          // Missing when it was deleted between the two queries.
          return tile ? [tile] : [];
        }),
        truncated: answers.some((answer) => answer.truncated),
      };
    },
  };
}
