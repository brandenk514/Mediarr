/** Which files are read is decided in SQL, so this needs Postgres, as in CI. */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '@mediarr/db';
import { openTestDatabase } from '../library-scan/test-stores.js';
import type { FileDetails } from './details.js';
import type { ProbeResult } from './ffprobe.js';
import { createFileDetailsStore, type FileDetailsStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const { libraryFileDetails, libraryFiles, rootFolders } = schema;

const NOW = new Date(Date.UTC(2026, 11, 27));
const FACTS = { size: 5_000_000_000, modifiedAt: new Date(1_700_000_000_123), inode: '7', device: '1' };
const DETAILS: ProbeResult = {
  details: {
    ...{ container: 'flac', durationMs: 1000, bitRate: 5_000_000_000, video: null, chapters: null, overdriveMarkers: null },
    ...{ audio: [], subtitles: [], tags: { title: 'Söng "1" \\ 🎵' } as FileDetails['tags'] },
  },
};

describe.skipIf(databaseUrl === undefined)('createFileDetailsStore', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let store: FileDetailsStore;
  let rootFolderId: string;

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    store = createFileDetailsStore(database.db);
  }, 60_000);
  afterAll(() => database?.close());
  beforeEach(async () => {
    await database.db.delete(rootFolders);
    const [folder] = await database.db
      .insert(rootFolders)
      .values({ moduleId: 'music', path: '/music' })
      .returning();
    rootFolderId = folder!.id;
  });

  type NewFile = typeof libraryFiles.$inferInsert;
  async function add(path: string, more: Partial<NewFile> = {}): Promise<string> {
    const [row] = await database.db
      .insert(libraryFiles)
      .values({ rootFolderId, module: 'music', path, ...FACTS, ...more })
      .returning();
    return row!.id;
  }
  const change = (id: string, set: Partial<NewFile>) =>
    database.db.update(libraryFiles).set(set).where(eq(libraryFiles.id, id));
  async function unread(now = NOW, after: string | null = null, limit = 100): Promise<string[]> {
    return (await store.unread({ rootFolderId, after, limit, now })).map(({ path }) => path);
  }

  it('lists new files page by page, without those nobody can or wants to read', async () => {
    await add('a');
    await add('B');
    await add('c');
    await add('gone', { missingSince: NOW });
    await add('ignored', { state: 'ignored' });
    await add('odd', { state: 'unidentified', reason: 'name_not_utf8' });
    expect(await unread()).toEqual(['B', 'a', 'c']);
    expect(await unread(NOW, 'B', 1)).toEqual(['a']);
    const [first] = await store.unread({ rootFolderId, after: null, limit: 1, now: NOW });
    expect(first).toMatchObject({ rootPath: '/music', path: 'B', ...FACTS });
  });

  it('reads the root folders of video, music and audiobooks', async () => {
    await database.db.insert(rootFolders).values([
      { moduleId: 'books', path: '/books' },
      { moduleId: 'tv', path: '/tv' },
      // Audiobooks ride the same background reading, so their MAY_PASS
      // errors are tried again after a day like the other modules' (#405
      // review — the list used to leave them out).
      { moduleId: 'audiobooks', path: '/audiobooks' },
    ]);
    expect((await store.folders()).map(({ path }) => path)).toEqual(['/audiobooks', '/music', '/tv']);
  });

  it('gives many files back at once, the way the read step asks for them', async () => {
    const a = await add('a');
    const b = await add('b');
    await store.save(b, FACTS, DETAILS, NOW);
    const found = await store.files([a, b, randomUUID()]);
    expect(found.size).toBe(2);
    expect(found.get(a)).toMatchObject({ file: { path: 'a', rootPath: '/music' }, stored: null });
    expect(found.get(b)!.stored).toEqual(DETAILS);
    // A file that changed since its details were saved is not current.
    await change(b, { ...FACTS, size: 1 });
    expect((await store.files([b])).get(b)!.stored).toBeNull();
    // An empty set answers an empty map, and asks nothing.
    expect(await store.files([])).toEqual(new Map());
  });

  it('gives back what it saved, and saves again over it', async () => {
    const id = await add('a');
    expect(await store.file(id)).toMatchObject({ file: { path: 'a' }, stored: null });
    await store.save(id, FACTS, { error: 'not_recognized' }, NOW);
    expect((await store.file(id))!.stored).toEqual({ error: 'not_recognized' });
    await store.save(id, FACTS, DETAILS, NOW);
    expect((await store.file(id))!.stored).toEqual(DETAILS);
    expect(await unread()).toEqual([]);
    expect(await store.file(randomUUID())).toBeNull();
  });

  it('wants a file again once it changed', async () => {
    const id = await add('a');
    await store.save(id, FACTS, DETAILS, NOW);
    for (const changed of [{ size: 1 }, { modifiedAt: NOW }]) {
      await change(id, { ...FACTS, ...changed });
      expect(await unread(), JSON.stringify(changed)).toEqual(['a']);
      expect((await store.file(id))!.stored).toBeNull();
    }
    // Moved, on a mount that numbers its files anew, or mounted anew.
    for (const same of [{ path: 'b' }, { inode: '8' }, { inode: '8', device: '2' }]) {
      await change(id, { ...FACTS, ...same });
      expect(await unread(), JSON.stringify(same)).toEqual([]);
    }
  });

  it('wants files again that an older reader read', async () => {
    await store.save(await add('a'), FACTS, DETAILS, NOW);
    await database.db.update(libraryFileDetails).set({ readerVersion: 0 });
    expect(await unread()).toEqual(['a']);
  });

  it('tries again after a day only what may have been the disk', async () => {
    await store.save(await add('damaged'), FACTS, { error: 'not_recognized' }, NOW);
    await store.save(await add('slow'), FACTS, { error: 'timed_out' }, NOW);
    expect(await unread(new Date(NOW.getTime() + 23 * 3_600_000))).toEqual([]);
    expect(await unread(new Date(NOW.getTime() + 25 * 3_600_000))).toEqual(['slow']);
  });

  it('does not mind that the file is gone', async () => {
    await store.save(randomUUID(), FACTS, DETAILS, NOW);
    const id = await add('a');
    await store.save(id, FACTS, DETAILS, NOW);
    await database.db.delete(libraryFiles);
    expect(await database.db.select().from(libraryFileDetails)).toEqual([]);
  });
});
