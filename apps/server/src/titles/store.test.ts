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

  it('asks nothing for no titles', async () => {
    const store = createTitleStore({} as MediarrDb);
    expect(await store.movies([])).toEqual([]);
  });
});
