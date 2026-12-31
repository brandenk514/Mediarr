/**
 * Search and paging on the library, missing and wanted lists (issue
 * #395). The modules run on their real stores over a database that records
 * each query and answers every count with 7.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type MediarrDb } from '@mediarr/db';
import { createBooksModule } from '@mediarr/module-books';
import { createMoviesModule } from '@mediarr/module-movies';
import { createMusicModule } from '@mediarr/module-music';
import { createTvModule } from '@mediarr/module-tv';
import type { ModuleContext } from '@mediarr/module-api';

const queries: Array<{ sql: string; params: unknown[] }> = [];
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const db = drizzle(
    async (sql, params, method) => {
      queries.push({ sql, params });
      if (!sql.includes('count(*)')) return { rows: [] };
      return { rows: [method === 'execute' ? { count: 7 } : [7]] };
    },
    { schema },
  ) as unknown as MediarrDb;
  const ctx = {
    db,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    enqueueJob: async () => '',
  } as ModuleContext;
  const app = express();
  for (const mod of [
    createTvModule(),
    createMoviesModule(),
    createMusicModule(),
    createBooksModule(),
  ]) {
    app.use(`/${mod.descriptor.id}`, mod.createRouter(ctx));
  }
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

beforeEach(() => {
  queries.length = 0;
});

/** The list query itself: the counts, profiles and episode stats beside it have no order. */
function listQuery() {
  const lists = queries.filter(({ sql }) => sql.includes(' order by '));
  expect(lists).toHaveLength(1);
  return lists[0]!;
}

// Paged in SQL, by the columns a search looks at and the order's last column.
const PAGED = [
  ['/tv/series', ['"tv_series"."title"'], '"tv_series"."id"'],
  ['/tv/missing', ['"tv_series"."title"', '"tv_episodes"."title"'], '"tv_episodes"."id"'],
  ['/tv/wanted', ['"tv_series"."title"', '"tv_episodes"."title"'], '"tv_episodes"."id"'],
  ['/movies/library', ['"movies"."title"'], '"movies"."id"'],
  ['/movies/missing', ['"movies"."title"'], '"movies"."id"'],
  ['/music/library', ['"music_artists"."name"'], '"music_artists"."id"'],
  ['/music/albums', ['"music_artists"."name"', '"music_albums"."title"'], '"music_albums"."id"'],
  ['/music/missing', ['"music_artists"."name"', '"music_albums"."title"'], '"music_albums"."id"'],
  ['/books/library', ['"book_authors"."name"'], '"book_authors"."id"'],
  ['/books/books', ['"book_authors"."name"', '"book_books"."title"'], '"book_books"."id"'],
  ['/books/missing', ['"book_authors"."name"', '"book_books"."title"'], '"book_books"."id"'],
] as const;

// Graded in memory, so searched in SQL but paged afterwards.
const GRADED = [
  [
    '/music/wanted',
    ['"music_artists"."name"', '"music_albums"."title"', '"music_tracks"."title"'],
    '"music_tracks"."id"',
  ],
  ['/books/wanted', ['"book_authors"."name"', '"book_books"."title"'], '"book_editions"."id"'],
] as const;

// Two lists in one answer; each half is covered by its own route or by name.
const ALL_PATHS = [...[...PAGED, ...GRADED].map(([path]) => path), '/movies/wanted'];

describe.each(ALL_PATHS)('GET %s', (path) => {
  it.each([
    'limit=0',
    'limit=201',
    'limit=-1',
    'limit=1.5',
    'limit=ten',
    'limit=',
    'offset=-1',
    'offset=x',
    'offset=99999999999',
    `q=${'x'.repeat(201)}`,
    'q=a&q=b',
    'q=%00',
  ])('rejects %s without asking the database', async (query) => {
    const res = await fetch(`${baseUrl}${path}?${query}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_query' });
    expect(queries).toEqual([]);
  });

  it('neither searches nor pages without parameters', async () => {
    const res = await fetch(`${baseUrl}${path}?q=%20`);
    expect(res.status).toBe(200);
    for (const { sql } of queries) {
      expect(sql).not.toMatch(/ilike|limit \$|offset|count\(\*\)/);
    }
  });
});

describe.each([...PAGED, ...GRADED])('GET %s', (path, searched, lastOrder) => {
  it('searches its names for the literal text', async () => {
    await fetch(`${baseUrl}${path}?q=${encodeURIComponent(' 100%_a ')}`);
    const { sql, params } = listQuery();
    expect(sql.match(/"\w+"\."\w+"(?= ilike)/g)).toEqual(searched);
    expect(params.filter((param) => param === '%100\\%\\_a%')).toHaveLength(searched.length);
  });

  it('ends its order in a unique column, so pages neither repeat nor skip a row', async () => {
    await fetch(`${baseUrl}${path}`);
    expect(listQuery().sql).toMatch(new RegExp(`order by .*${lastOrder.replace('.', '\\.')} asc$`));
  });
});

describe.each(PAGED)('GET %s', (path) => {
  it('reads one page and counts every match', async () => {
    const res = await fetch(`${baseUrl}${path}?q=a&limit=20&offset=40`);
    expect(res.status).toBe(200);
    // `total`, or `upgradeCandidatesTotal` for the wanted episodes.
    expect(Object.values((await res.json()) as object)).toContain(7);

    const list = listQuery();
    expect(list.sql).toMatch(/limit \$\d+ offset \$\d+$/);
    expect(list.params.slice(-2)).toEqual([20, 40]);
    const count = queries.find(({ sql }) => sql.includes('count(*)'));
    // The same condition as the list, or the total belongs to another search.
    expect(count?.sql).toContain('ilike');
    const joined = ['tv', 'movies']; // the module whose profile names are joined in
    const params = list.params.slice(0, -2).filter((param) => !joined.includes(param as string));
    // Music and books count the missing in their columns, ahead of the condition.
    expect(count?.params).toEqual(params.slice(-(count?.params.length ?? 0)));
  });
});

describe('GET /movies/wanted', () => {
  it('searches both halves and pages the missing one', async () => {
    const res = await fetch(`${baseUrl}/movies/wanted?q=a&limit=20&offset=40`);
    expect(await res.json()).toEqual({
      missing: [],
      missingTotal: 7,
      upgradeCandidates: [],
      upgradeCandidatesTotal: 0,
    });
    const [missing, withFile] = queries.filter(({ sql }) => sql.includes(' order by '));
    expect(missing?.sql).toMatch(/ilike .* limit \$\d+ offset \$\d+$/);
    expect(withFile?.sql).toMatch(/ilike /);
    // Which of these are candidates is only known once they are graded.
    expect(withFile?.sql).not.toContain('limit');
  });
});
