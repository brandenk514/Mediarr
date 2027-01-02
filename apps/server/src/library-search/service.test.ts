import { describe, expect, it, vi } from 'vitest';
import type { LibrarySearchHit, ModuleDto } from '@mediarr/shared';
import type { TitleStore } from '../titles/store.js';
import type { LibrarySearchInput } from './library-search.js';
import { createSearchService } from './service.js';

const MODULES = ['tv', 'movies', 'music', 'books', 'audiobooks'].map(
  (id): ModuleDto => ({ id, name: id, description: '', path: `/api/v1/modules/${id}` }),
);

function hit(
  module: LibrarySearchHit['module'],
  type: LibrarySearchHit['type'],
  title: string,
): LibrarySearchHit {
  return { module, type, id: `${type}:${title}`, title, context: null, year: null, monitored: true };
}

/** Answers with a tile for every id it is asked for, except the deleted ones. */
function titleStore(deleted: string[]): TitleStore {
  const load = (kind: LibrarySearchHit['type']) => async (ids: string[]) =>
    ids
      .filter((id) => !deleted.includes(id))
      .map((id) => ({
        title: {
          kind, id, title: id.slice(kind.length + 1), year: null, creator: null,
          artworkUrl: null, posterUrl: null,
        },
        createdAt: new Date(0),
      }));
  return {
    series: load('series'), movies: load('movie'), artists: load('artist'),
    albums: load('album'), authors: load('author'), books: load('book'),
    audiobooks: load('audiobook'), audiobookAuthors: load('audiobookAuthor'),
    audiobookSeries: load('audiobookSeries'),
  } as unknown as TitleStore;
}

function setup(
  hits: LibrarySearchHit[],
  { hidden = [] as string[], modules = MODULES, deleted = [] as string[], truncated = '' } = {},
) {
  const search = vi.fn(async ({ module }: LibrarySearchInput) => ({
    results: hits.filter((candidate) => candidate.module === module),
    truncated: module === truncated,
  }));
  const service = createSearchService({
    librarySearch: { search },
    titles: titleStore(deleted),
    registry: { list: () => modules },
    visibility: { getHidden: async () => hidden },
  });
  const find = async (query: string) =>
    (await service.search(query)).results.map((title) => title.id);
  return { service, search, find };
}

const DUNE = [
  hit('tv', 'series', 'Children of Dune'),
  hit('tv', 'series', 'Dune: Prophecy'),
  hit('movies', 'movie', 'DUNE'),
  hit('music', 'artist', 'Dune Rats'),
  hit('music', 'album', 'Jodorowsky’s Dune'),
  hit('books', 'author', 'Dune Author'),
  hit('books', 'book', 'Dune'),
  hit('audiobooks', 'audiobook', 'Dune'),
  hit('audiobooks', 'audiobookSeries', 'Dune Chronicles'),
  hit('audiobooks', 'audiobookAuthor', 'Frank Herbert'),
];

describe('search service (#588)', () => {
  it('puts the best matches of all kinds first', async () => {
    const { find } = setup(DUNE);
    expect(await find('dune')).toEqual([
      'movie:DUNE',
      'book:Dune',
      'series:Dune: Prophecy',
      'artist:Dune Rats',
      'author:Dune Author',
      'series:Children of Dune',
      'album:Jodorowsky’s Dune',
    ]);
  });

  it('keeps the audiobooks out until #413 draws their pages (#411 review)', async () => {
    // A search hit must route to a page, and the audiobook pages do not
    // exist yet — the service answers the four modules whose pages do, and
    // never asks the search for an audiobook kind. The code for the kinds
    // stays; it joins the list with the pages.
    const { find, search } = setup(DUNE);
    expect(await find('dune')).not.toContain('audiobook:Dune');
    expect(search.mock.calls.map(([input]) => input.module)).toEqual([
      'tv',
      'movies',
      'music',
      'books',
    ]);
  });

  it('does not search hidden modules, or ones that are not installed', async () => {
    const { find, search } = setup(DUNE, {
      hidden: ['books', 'tv'],
      modules: MODULES.filter((mod) => mod.id !== 'music'),
    });
    expect(await find('dune')).toEqual(['movie:DUNE']);
    expect(search.mock.calls.map(([input]) => input.module)).toEqual(['movies']);
  });

  it('leaves out a title that was deleted in the meantime', async () => {
    const { find } = setup(DUNE.slice(2, 4), { deleted: ['movie:DUNE'] });
    expect(await find('dune')).toEqual(['artist:Dune Rats']);
  });

  it('says when any module had more matches', async () => {
    expect((await setup(DUNE).service.search('dune')).truncated).toBe(false);
    expect((await setup(DUNE, { truncated: 'music' }).service.search('dune')).truncated).toBe(true);
  });
});
