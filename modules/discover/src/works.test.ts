import { describe, expect, it } from 'vitest';
import type { BooksCatalogWork } from '@mediarr/module-books';
import type { MusicCatalogAlbum } from '@mediarr/module-music';
import { createWorkCatalogs, withoutRepeats, type Work, type WorkCatalogClients } from './works.js';
import { findInLibrary, type WorkRef } from './work-status.js';

const NOVA = { artistMbid: 'nova', name: 'Nova Lane' };
const album = (id: string, title: string, over: Partial<MusicCatalogAlbum> = {}) => ({
  ...{ releaseGroupId: id, title, disambiguation: null, primaryType: 'Album' },
  ...{ firstReleaseYear: 2019, firstReleaseDate: '2019-03-01', artists: [NOVA], ...over },
});
const IDA = { authorKey: 'OL1A', name: 'Ida Quill' };
const book = (id: string, title: string, over: Partial<BooksCatalogWork> = {}) => ({
  ...{ workKey: id, title, authors: [IDA], firstPublishYear: 1950, coverImageUrl: null, ...over },
});

const unused = async () => {
  throw new Error('not asked for');
};
function catalogs(answers: {
  music?: Partial<WorkCatalogClients['music']>;
  books?: Partial<WorkCatalogClients['books']>;
}) {
  return createWorkCatalogs({
    music: {
      ...{ searchAlbums: unused, findAlbum: unused, listAlbums: unused },
      ...{ searchArtists: async () => [], getArtist: unused, ...answers.music },
    },
    books: { searchWorks: unused, findWork: unused, listWorks: unused, ...answers.books },
  });
}

describe('albums', () => {
  it('come with the artists that the words find', async () => {
    const { works, creators } = await catalogs({
      music: {
        searchAlbums: async () => [
          album('1', 'First Light', { firstReleaseDate: '2019' }),
          album('2', 'By nobody', { artists: [] }),
        ],
        searchArtists: async () => [
          { artistMbid: 'NOVA', name: 'Nova Lane', disambiguation: 'the duo', score: 100 },
        ],
      },
    }).album.search('nova');
    expect(works).toEqual([
      {
        ...{ type: 'album', providerId: '1', title: 'First Light', note: null, kind: 'album' },
        ...{ creators: [{ id: 'nova', name: 'Nova Lane' }], releaseDate: '2019' },
        posterUrl: 'https://coverartarchive.org/release-group/1/front-500',
      },
    ]);
    expect(creators).toEqual([{ id: 'nova', name: 'Nova Lane', note: 'the duo' }]);
  });

  it('are listed while the search for artists fails, with the artists they name', async () => {
    const music = {
      searchAlbums: async () => [album('1', 'First Light')],
      searchArtists: unused,
    };
    const { works, creators } = await catalogs({ music }).album.search('nova');
    expect(works.map(({ title }) => title)).toEqual(['First Light']);
    expect(creators).toEqual([{ id: 'nova', name: 'Nova Lane', note: null }]);
    await expect(
      catalogs({ music: { ...music, searchAlbums: unused } }).album.search('nova'),
    ).rejects.toThrow('not asked for');
  });

  it('of an artist go before the EPs, the newest first', async () => {
    const found = await catalogs({
      music: {
        getArtist: async () => ({
          ...{ artistMbid: 'nova', name: 'Nova Lane', sortName: null, disambiguation: null },
          ...{ type: null, country: null, beginDate: null, releases: [] },
        }),
        listAlbums: async () => ({
          albums: [
            album('1', 'Undated', { firstReleaseDate: null }),
            album('2', 'An EP', { primaryType: 'EP', firstReleaseDate: '2024' }),
            album('3', 'Old', { firstReleaseDate: '2001-02' }),
            album('4', 'New'),
          ],
          isCut: true,
        }),
      },
    }).album.creator('nova');
    expect(found?.works.map(({ title }) => title)).toEqual(['New', 'Old', 'Undated', 'An EP']);
    expect(found).toMatchObject({ name: 'Nova Lane', isCut: true });
  });

  it('of nobody cannot be asked for', async () => {
    const { album: music } = catalogs({
      music: { findAlbum: async () => album('1', 'By nobody', { artists: [] }) },
    });
    expect(await music.find('1')).toBeNull();
  });
});

describe('books', () => {
  it('come with those of their authors whose name has the words', async () => {
    const tom = { authorKey: 'OL2A', name: 'Tom Reed' };
    const { creators } = await catalogs({
      books: {
        searchWorks: async () => [
          book('OL1W', 'The Long Field'),
          book('OL2W', 'About Ida Quill', { authors: [tom, IDA] }),
        ],
      },
    }).book.search('ida  QUILL');
    expect(creators).toEqual([{ id: 'OL1A', name: 'Ida Quill', note: null }]);
  });

  it('of an author nobody knows are not found', async () => {
    const { book: books } = catalogs({
      books: { listWorks: async () => ({ works: [], isCut: false }) },
    });
    expect(await books.creator('OL9A')).toBeNull();
  });
});

const work = (providerId: string, title: string, over: Partial<Work> = {}): Work => ({
  ...{ type: 'album', providerId, title, note: null, kind: 'album', posterUrl: null },
  ...{ creators: [{ id: 'nova', name: 'Nova Lane' }], releaseDate: '2019', ...over },
});

describe('withoutRepeats', () => {
  it('keeps one of each title, and the album instead of the EP', () => {
    const kept = withoutRepeats([
      work('1', 'Light', { kind: 'ep' }),
      work('2', 'LIGHT'),
      work('3', 'Light', { releaseDate: null }),
      // From another year, or by somebody else.
      work('4', 'Light', { releaseDate: '1994-05' }),
      work('5', 'Light', { creators: [{ id: 'other', name: 'Nova Lane' }] }),
    ]);
    expect(kept.map(({ providerId }) => providerId)).toEqual(['2', '4', '5']);
  });
});

describe('findInLibrary', () => {
  const row = {
    ...{ id: 'a', providerId: null, title: 'Light', year: null, date: null },
    ...{ creatorId: null, creatorName: 'Nova Lane', hasFile: false, isComplete: true },
  };
  it.each([
    ['the id, whatever the name', {}, { providerId: '1', title: 'Another' }, true],
    ['the name', {}, {}, true],
    ['the name, next to the id of a release', {}, { providerId: 'release', year: 2019 }, true],
    ['the name as a folder has it', { title: 'Light/Dark' }, { title: 'light dark' }, true],
    ['the known link', { title: 'X', libraryId: 'a' }, {}, true],
    ['the name in another year', {}, { providerId: 'other', year: 1994 }, true],
    ['not a name of nothing but signs', { title: '?' }, { title: '"::"' }, false],
    ['not the name by another artist', {}, { creatorName: 'Other' }, false],
    ['not the name by a namesake', {}, { creatorId: 'other' }, false],
  ] as [string, Partial<WorkRef>, Partial<typeof row>, boolean][])('goes by %s', (_, ref, over, isFound) => {
    const found = findInLibrary('album', { ...work('1', 'Light'), ...ref }, [{ ...row, ...over }]);
    expect(found !== undefined).toBe(isFound);
  });

  it.each([
    ['an identified book', { providerId: 'other', year: 1994 }, false],
    ['its date', { providerId: 'other', date: '1994-01-01' }, false],
    ['the same year', { providerId: 'other', year: 2019 }, true],
    // It can be the year of the edition.
    ['a book without a key', { year: 1994 }, true],
  ] as [string, object, boolean][])('tells books apart by the year of %s', (_, over, isFound) => {
    const found = findInLibrary('book', work('1', 'Light'), [{ ...row, ...over }]);
    expect(found !== undefined).toBe(isFound);
  });
});
