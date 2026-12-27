import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createHomeStore, mergeNewest, newestTitles } from './store.js';

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

/** A library whose items, newest first, belong to these titles. */
function library(titleIds: string[]) {
  const limits: number[] = [];
  const walk = async (limit: number) => {
    limits.push(limit);
    return titleIds
      .slice(0, limit)
      .map((titleId, index) => ({ titleId, addedAt: new Date(1e12 - index) }));
  };
  return { walk, limits };
}

describe('newestTitles (#587)', () => {
  it('lists each title once, dated by its newest item', async () => {
    const { walk, limits } = library(['a', 'a', 'b', 'a', 'c']);
    expect(await newestTitles(walk, 2)).toEqual([
      { titleId: 'a', addedAt: new Date(1e12) },
      { titleId: 'b', addedAt: new Date(1e12 - 2) },
    ]);
    expect(limits).toHaveLength(1);
  });

  it('looks further when one long series fills the first walk', async () => {
    const { walk, limits } = library([...Array<string>(500).fill('long'), 'b', 'c']);
    expect((await newestTitles(walk, 3)).map((title) => title.titleId)).toEqual(['long', 'b', 'c']);
    expect(limits).toEqual([200, 2000]);
  });

  it('stops at the end of a library with too few titles', async () => {
    const { walk, limits } = library(['a', 'b']);
    expect(await newestTitles(walk, 20)).toHaveLength(2);
    expect(limits).toHaveLength(1);
  });
});

describe('mergeNewest (#587)', () => {
  it('orders by date, takes the newest copy of a title, and puts undated ones last', () => {
    const merged = mergeNewest(
      [
        [{ titleId: 'a', addedAt: day(5) }, { titleId: 'undated', addedAt: null }],
        [{ titleId: 'b', addedAt: day(7) }, { titleId: 'a', addedAt: day(9) }],
      ],
      20,
    );
    expect(merged.map((title) => title.titleId)).toEqual(['a', 'b', 'undated']);
  });
});

/** Answers each query by the first pattern it matches, and records them all. */
function fakeDb(answers: [RegExp, unknown[][]][]) {
  const queries: string[] = [];
  const db = drizzle(
    async (sql) => {
      queries.push(sql);
      return { rows: answers.find(([pattern]) => pattern.test(sql))?.[1] ?? [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

const LIBRARIES = /from "media_libraries"/;
const WALK = /from "media_items" inner join/;
const ADDED = '2026-12-20 10:00:00+00';
const CREATED = '2026-12-01 10:00:00+00';

describe('home store (#587)', () => {
  it('walks each library along its index, and asks no more when it is empty', async () => {
    const { db, queries } = fakeDb([[LIBRARIES, [['lib-1'], ['lib-2']]]]);
    expect(await createHomeStore(db).recentMovies(20)).toEqual([]);
    const walks = queries.filter((sql) => WALK.test(sql));
    expect(walks).toHaveLength(2);
    // Written exactly as the index is ordered, or Postgres sorts the library.
    expect(walks[0]).toContain('order by "media_items"."added_at" desc nulls last limit');
    expect(queries).toHaveLength(4);
  });

  it('leaves out titles without a file', async () => {
    const { db, queries } = fakeDb([]);
    const store = createHomeStore(db);
    await store.recentMovies(20);
    await store.recentSeries(20);
    await store.recentAlbums(20);
    await store.recentBooks(20);
    const unlinked = queries.filter((sql) => !LIBRARIES.test(sql));
    expect(unlinked).toHaveLength(4);
    for (const sql of unlinked) expect(sql).toContain('"file_path" is not null');
  });

  it('describes a movie, and features it with its large backdrop', async () => {
    const { db } = fakeDb([
      [LIBRARIES, [['lib-1']]],
      [WALK, [['m1', ADDED]]],
      [
        /"overview"/,
        [['m1', 'Metropolis', 'A city.', '/poster', '/wide.jpg', 1927,
          { resolution: '2160p', source: 'bluray', gradedFrom: 'filename' }, 'item', null, CREATED]],
      ],
    ]);
    expect(await createHomeStore(db).recentMovies(20)).toEqual([
      {
        addedAt: new Date(ADDED),
        title: {
          kind: 'movie', id: 'm1', title: 'Metropolis', year: 1927, creator: null,
          artworkUrl: 'https://image.tmdb.org/t/p/w780/wide.jpg', posterUrl: '/poster',
        },
        featured: {
          kind: 'movie', id: 'm1', title: 'Metropolis', year: 1927, overview: 'A city.',
          seasons: null, resolution: '2160p',
          artworkUrl: 'https://image.tmdb.org/t/p/w1280/wide.jpg',
        },
      },
    ]);
  });

  it('gives a series without a TMDB backdrop the one from an episode', async () => {
    const { db } = fakeDb([
      [LIBRARIES, [['lib-1']]],
      [/count\(distinct/, [['s1', 2]]],
      [/distinct on/, [['s1', 'item-9', 'tag']]],
      [WALK, [['s1', ADDED], ['s1', CREATED]]],
      [/"overview"/, [['s1', 'Sherlock Holmes', null, null, null, '1954-10-18 00:00:00+00', CREATED]]],
    ]);
    const [entry, ...others] = await createHomeStore(db).recentSeries(20);
    expect(others).toEqual([]);
    expect(entry?.title).toMatchObject({
      year: 1954,
      artworkUrl: '/api/v1/media-servers/items/item-9/artwork?type=backdrop&width=780',
    });
    expect(entry?.featured).toMatchObject({ seasons: 2 });
  });

  it('gives an album no artwork address when its item has no picture', async () => {
    const { db } = fakeDb([
      [LIBRARIES, [['lib-1']]],
      [WALK, [['a1', ADDED]]],
      [/"thumb_key"/, [['a1', 'The Planets', 1918, 'Gustav Holst', 'item', null, CREATED]]],
    ]);
    const [entry] = await createHomeStore(db).recentAlbums(20);
    expect(entry).toMatchObject({
      title: { kind: 'album', creator: 'Gustav Holst', artworkUrl: null },
      featured: null,
    });
  });
});
