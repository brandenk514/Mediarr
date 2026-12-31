import { schema, type MediarrDb } from '@mediarr/db';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createHomeStore, mergeNewest, newestTitles } from './store.js';

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

/** A walk whose rows, newest first, belong to these titles. */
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

  it('stops at the end of the walk with too few titles', async () => {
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

const ADDED = '2026-12-20 10:00:00+00';
const CREATED = '2026-12-01 10:00:00+00';

/**
 * The walks and reads each module's recent* makes (#638): the dated walk
 * orders by the module's own added_at column along its partial index, the
 * undated read orders by created_at. Each pattern pins one query to one
 * answer — the old /distinct on/ pattern collided with the undated reads'
 * inline subqueries, and the library walk is gone, so no pattern matches
 * media_libraries or media_items anymore.
 */
const MOVIES_DATED = /order by "movies"."added_at" desc/;
const SERIES_DATED = /order by "tv_episodes"."added_at" desc/;
const SERIES_UNDATED = /"with_file"/;
const ALBUMS_DATED = /order by "music_albums"."added_at" desc/;
const BOOKS_DATED = /order by "book_editions"."added_at" desc/;

describe('home store (#587, reworked by #638)', () => {
  it('walks the module own added_at index, and asks no more when it is empty', async () => {
    const { db, queries } = fakeDb([]);
    expect(await createHomeStore(db).recentMovies(20)).toEqual([]);
    const walks = queries.filter((sql) => MOVIES_DATED.test(sql));
    expect(walks).toHaveLength(1);
    // Written exactly as the partial index is ordered, nulls last included,
    // or Postgres sorts the table.
    expect(walks[0]).toContain('"movies"."added_at" is not null');
    expect(walks[0]).toContain('order by "movies"."added_at" desc nulls last limit');
    // The dated walk and the undated read — and nothing else: the old
    // per-library media_items walk is gone (#638).
    expect(queries).toHaveLength(2);
  });

  it('orders every dated walk the way its index is built', async () => {
    const { db, queries } = fakeDb([]);
    const store = createHomeStore(db);
    await store.recentMovies(20);
    await store.recentSeries(20);
    await store.recentAlbums(20);
    await store.recentBooks(20);
    for (const table of [schema.movies, schema.tvEpisodes, schema.musicAlbums, schema.bookEditions]) {
      const { name, indexes } = getTableConfig(table);
      const index = indexes.find(({ config }) =>
        config.columns.some((column) => 'name' in column && column.name === 'added_at'),
      );
      const [column] = index?.config.columns ?? [];
      expect(column).toMatchObject({ indexConfig: { order: 'desc', nulls: 'last' } });
      const walk = queries.find((sql) => sql.includes(`"${name}"."added_at" is not null`));
      expect(walk).toContain(`order by "${name}"."added_at" desc nulls last limit`);
    }
  });

  it('leaves out titles without a file', async () => {
    const { db, queries } = fakeDb([]);
    const store = createHomeStore(db);
    await store.recentMovies(20);
    await store.recentSeries(20);
    await store.recentAlbums(20);
    await store.recentBooks(20);
    // Every module reads two ways: the dated walk over added_at, and the
    // undated read over the has-file rule (#638) with no date yet.
    expect(queries).toHaveLength(8);
    const undated = queries.filter((sql) => /"added_at" is null/.test(sql));
    expect(undated).toHaveLength(4);
    for (const sql of undated) {
      expect(sql).toContain('"file_path" is not null');
      expect(sql).toContain('"media_item_id" is not null');
    }
    expect(queries.filter((sql) => /"added_at" is not null/.test(sql))).toHaveLength(4);
    // The books walk orders by book_editions.added_at like the others (#638).
    expect(queries.some((sql) => BOOKS_DATED.test(sql))).toBe(true);
  });

  it('describes a movie, and features it with its large backdrop', async () => {
    const { db } = fakeDb([
      [MOVIES_DATED, [['m1', ADDED]]],
      [
        /"overview"/,
        [['m1', 7, 'Metropolis', 'A city.', '/poster', null, null, '/wide.jpg', 1927,
          { resolution: '2160p', source: 'bluray', gradedFrom: 'filename' }, 'item', null, CREATED]],
      ],
    ]);
    expect(await createHomeStore(db).recentMovies(20)).toEqual([
      {
        addedAt: new Date(ADDED),
        title: {
          kind: 'movie', id: 'm1', tmdbId: 7, title: 'Metropolis', year: 1927, creator: null,
          artworkUrl: 'https://image.tmdb.org/t/p/w780/wide.jpg', posterUrl: '/poster',
        },
        featured: {
          kind: 'movie', id: 'm1', tmdbId: 7, title: 'Metropolis', year: 1927, overview: 'A city.',
          seasons: null, resolution: '2160p',
          artworkUrl: 'https://image.tmdb.org/t/p/w1280/wide.jpg',
        },
      },
    ]);
  });

  it('gives a series without a TMDB backdrop the one from an episode', async () => {
    const { db } = fakeDb([
      // The undated read first in the answer order: its inline subquery
      // also carries /distinct on/, which must stay the backdrop query's.
      [SERIES_UNDATED, []],
      [/count\(distinct/, [['s1', 2]]],
      [/distinct on/, [['s1', 'item-9', 'tag']]],
      [SERIES_DATED, [['s1', ADDED], ['s1', CREATED]]],
      [/"overview"/, [['s1', null, 'Sherlock Holmes', null, null, null, null, null, '1954-10-18 00:00:00+00', CREATED]]],
    ]);
    const [entry, ...others] = await createHomeStore(db).recentSeries(20);
    expect(others).toEqual([]);
    expect(entry?.title).toMatchObject({
      tmdbId: null,
      year: 1954,
      artworkUrl: '/api/v1/media-servers/items/item-9/artwork?type=backdrop&width=780',
    });
    expect(entry?.featured).toMatchObject({ seasons: 2 });
  });

  it('gives an album no artwork address when its item has no picture', async () => {
    const { db } = fakeDb([
      [ALBUMS_DATED, [['a1', ADDED]]],
      [/"thumb_key"/, [['a1', 'The Planets', 1918, 'Gustav Holst', null, 'item', null, CREATED]]],
    ]);
    const [entry] = await createHomeStore(db).recentAlbums(20);
    expect(entry).toMatchObject({
      title: { kind: 'album', creator: 'Gustav Holst', artworkUrl: null },
      featured: null,
    });
  });
});

