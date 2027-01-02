import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createTitleStore } from './store.js';

const CREATED = '2026-12-01 10:00:00+00';

/** Answers every query with these rows; the Home store's tests cover the other kinds. */
function storeWith(rows: unknown[][]) {
  return createTitleStore(
    drizzle(async () => ({ rows }), { schema }) as unknown as MediarrDb,
  );
}

describe('title store (#588)', () => {
  it('gives an artist their own picture, or else the cover of an album', async () => {
    const artists = await storeWith([
      ['a1', 'Gustav Holst', 'v9', null, CREATED],
      ['a2', 'Clara Schumann', null, null, CREATED],
      ['a4', 'Amy Beach', null, { albumId: 'al1', version: 'v1' }, CREATED],
    ]).artists(['a1', 'a2', 'a4']);
    expect(artists.map(({ title }) => title.artworkUrl)).toEqual([
      '/api/v1/artwork/artist/a1/cover?width=600&v=v9',
      null,
      '/api/v1/artwork/album/al1/cover?width=600&v=v1',
    ]);
    expect(artists[0]?.title).toMatchObject({ kind: 'artist', title: 'Gustav Holst' });
  });

  it('gives an author the photo that belongs to their OpenLibrary key', async () => {
    const [author] = await storeWith([['b1', 'H. G. Wells', 'OL13066A', CREATED]]).authors(['b1']);
    expect(author?.title).toMatchObject({
      kind: 'author',
      artworkUrl: 'https://covers.openlibrary.org/a/olid/OL13066A-M.jpg',
    });
  });

  it('gives an audiobook its published year and first author, and its cover address (#410)', async () => {
    // The rows are in the select's column order; the fifth value is the
    // cover's version from the artwork table (#410, #826 review).
    const books = await storeWith([
      ['ab1', 'Dune', '1965-01-01', 'Frank Herbert', 'v9', CREATED],
      ['ab2', 'Solaris', null, null, null, CREATED],
    ]).audiobooks(['ab1', 'ab2']);
    expect(books[0]?.title).toMatchObject({
      kind: 'audiobook',
      title: 'Dune',
      year: 1965,
      creator: 'Frank Herbert',
      // The artwork table carries the audiobook kinds since #410 landed
      // them: the cover's address comes with the row, null without one.
      artworkUrl: '/api/v1/artwork/audiobook/ab1/cover?width=600&v=v9',
    });
    expect(books[1]?.title).toMatchObject({ year: null, creator: null, artworkUrl: null });
  });

  it('gives audiobook authors and series their names as titles (#411)', async () => {
    // The author's row carries the image's version like a book's cover does
    // (#410, #826 review), so the address answers with it.
    const [author] = await storeWith([['aa1', 'Frank Herbert', 'v9', CREATED]]).audiobookAuthors(['aa1']);
    expect(author?.title).toMatchObject({
      kind: 'audiobookAuthor',
      title: 'Frank Herbert',
      artworkUrl: '/api/v1/artwork/audiobookAuthor/aa1/cover?width=600&v=v9',
    });
    const [series] = await storeWith([['as1', 'Dune Chronicles', CREATED]]).audiobookSeries(['as1']);
    expect(series?.title).toMatchObject({
      kind: 'audiobookSeries',
      title: 'Dune Chronicles',
      // A series is not an artwork kind: it never answers an address (#410).
      artworkUrl: null,
    });
  });

  it('asks nothing for no titles', async () => {
    const store = createTitleStore({} as MediarrDb);
    expect(await store.movies([])).toEqual([]);
    expect(await store.audiobooks([])).toEqual([]);
    expect(await store.audiobookAuthors([])).toEqual([]);
    expect(await store.audiobookSeries([])).toEqual([]);
  });
});
