/** What migrations 0054 to 0057 (issue #648) make of each kind of install, against Postgres. */
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb, MIGRATIONS_FOLDER, runMigrations, schema, type MediarrDb } from '@mediarr/db';
import { movieHasFile } from '@mediarr/module-movies';
import { readLibraryMatch } from './settings.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
/** The last migration of the versions that read a media server. */
const LAST_BEFORE = 53;
const SWITCHED_AT = '2026-12-31T10:00:00.000Z';

const SERVER = `
  insert into media_servers (id, name, type, url)
    values ('00000000-0000-4000-8000-0000000000a1', 'Server', 'plex', 'http://server');
  insert into media_libraries (id, media_server_id, external_id, content_type, module_id, name, path)
    values ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000a1', '1', 'movies', 'movies', 'Movies', '/data/movies|/data/more');
  insert into media_items (id, media_library_id, external_id, content_type, title, details) values
    ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000b1', '1', 'movie', 'Heat', '{"filePath": "/data/movies/Heat.mkv"}'),
    ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000b1', '2', 'movie', 'Up', '{"filePath": "/data/movies/Up.mkv"}'),
    ('00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-0000000000b1', '3', 'musicalbum', 'Moon Safari', '{}');`;
/** One that the server has, one whose path only the server knows, one that nobody has. */
const SYNCED = `
  insert into movies (title, media_item_id, file_path, added_at) values
    ('Heat', '00000000-0000-4000-8000-0000000000c1', '/data/movies/Heat.mkv', '2024-03-04T05:06:07Z'),
    ('Up', '00000000-0000-4000-8000-0000000000c2', null, null),
    ('Wanted', null, null, null);
  insert into music_artists (id, name) values ('00000000-0000-4000-8000-0000000000d1', 'Air');
  insert into music_albums (artist_id, title, media_item_id)
    values ('00000000-0000-4000-8000-0000000000d1', 'Moon Safari', '00000000-0000-4000-8000-0000000000c3');`;
const setting = (value: object) =>
  `insert into settings (key, value) values ('library.source', '${JSON.stringify(value)}');`;
const ON_SERVER = setting({ source: 'media_server', switchedAt: null, searchesPaused: false });
const switched = (searchesPaused: boolean) =>
  setting({ source: 'folders', switchedAt: SWITCHED_AT, searchesPaused });
/** A movie that was matched to its file. */
const MATCHED = `
  insert into root_folders (id, module_id, path)
    values ('00000000-0000-4000-8000-0000000000e1', 'movies', '/media/movies');
  insert into library_files (id, root_folder_id, module, path, size, modified_at, inode, device)
    values ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-0000000000e1', 'movies', 'Heat.mkv', 1, now(), '1', '1');
  insert into movies (id, title, file_path, library_file_id)
    values ('00000000-0000-4000-8000-000000000001', 'Heat', '/media/movies/Heat.mkv', '00000000-0000-4000-8000-0000000000f1'),
      ('00000000-0000-4000-8000-000000000002', 'Gone', null, null);
  insert into library_switch_rows (table_name, row_id, before, after) values
    ('movies', '00000000-0000-4000-8000-000000000001', '{}', '{}'),
    ('movies', '00000000-0000-4000-8000-000000000002', '{}', '{}');`;

describe.skipIf(databaseUrl === undefined)('updating an install that had a media server (#648)', () => {
  const admin = createDb(databaseUrl ?? 'postgres://unused');
  const created: { db: MediarrDb; name: string }[] = [];
  let before: string;

  beforeAll(async () => {
    before = await mkdtemp(join(tmpdir(), 'mediarr-migrations-'));
    await cp(MIGRATIONS_FOLDER, before, { recursive: true });
    const journalPath = join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter(({ idx }) => idx <= LAST_BEFORE);
    await writeFile(journalPath, JSON.stringify(journal));
  });
  afterAll(async () => {
    for (const { db, name } of created) {
      await db.$client.end();
      await admin.$client.unsafe(`drop database ${name}`);
    }
    await admin.$client.end();
    await rm(before, { recursive: true, force: true });
  });

  async function updated(seed: string) {
    const name = `mediarr_test_${randomUUID().replaceAll('-', '')}`;
    await admin.$client.unsafe(`create database ${name}`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${name}`;
    const db = createDb(url.href);
    created.push({ db, name });
    await migrate(db, { migrationsFolder: before });
    await db.$client.unsafe(seed);
    await runMigrations(db);
    const has = await db
      .select({ title: schema.movies.title, hasFile: movieHasFile(), path: schema.movies.filePath })
      .from(schema.movies)
      .orderBy(schema.movies.title);
    return {
      match: await readLibraryMatch(db),
      old: await db.select().from(schema.libraryOldFiles),
      movies: has.map(({ title, hasFile, path }) => [title, hasFile, path]),
      settings: (await db.select().from(schema.settings)).map(({ key }) => key),
    };
  }

  it.each([
    ['with the setting', ON_SERVER],
    ['from a version before the setting', ''],
  ])('waits to be matched, and looks for nothing until then (%s)', async (_name, source) => {
    const { match, old, movies, settings } = await updated(SERVER + SYNCED + source);
    expect(match).toEqual({ step: 'match', matchedAt: null });
    expect(movies).toEqual([
      ['Heat', true, '/data/movies/Heat.mkv'],
      ['Up', true, '/data/movies/Up.mkv'],
      ['Wanted', false, null],
    ]);
    const library = {
      libraryId: '00000000-0000-4000-8000-0000000000b1',
      libraryFolders: '/data/movies|/data/more',
    };
    expect(old).toHaveLength(3);
    expect(old).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ module: 'movies', path: '/data/movies/Heat.mkv', ...library }),
        expect.objectContaining({ module: 'movies', path: '/data/movies/Up.mkv', ...library }),
        // The album without tracks.
        expect.objectContaining({ module: 'music', path: null }),
      ]),
    );
    expect(settings).toEqual(['library.match']);
  }, 60_000);

  it('knows the titles of a server that was removed before', async () => {
    const title = `insert into movies (title, file_path) values ('Heat', '/data/movies/Heat.mkv');`;
    const { match, old } = await updated(title);
    expect(match.step).toBe('match');
    expect(old).toMatchObject([{ module: 'movies', path: '/data/movies/Heat.mkv', libraryId: null }]);
  }, 60_000);

  it.each([
    ['that somebody still has to look at', true, 'review', 2],
    ['that is done', false, 'done', 0],
  ] as const)('keeps a switch %s', async (_name, isPaused, step, rows) => {
    const { match, old, movies } = await updated(SERVER + MATCHED + switched(isPaused));
    expect(match).toEqual({ step, matchedAt: SWITCHED_AT });
    expect(old).toHaveLength(rows);
    expect(movies).toEqual([
      ['Gone', false, null],
      ['Heat', true, '/media/movies/Heat.mkv'],
    ]);
  }, 60_000);

  it('has nothing to match without a library from a server', async () => {
    const own = setting({ source: 'folders', switchedAt: null, searchesPaused: false });
    for (const seed of ['', own, SERVER.split(';')[0]! + ';' + ON_SERVER]) {
      const { match, old, settings } = await updated(seed);
      expect(match).toEqual({ step: 'done', matchedAt: null });
      expect([old, settings]).toEqual([[], []]);
    }
  }, 60_000);
});
