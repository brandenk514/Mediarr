import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import type { RootFolderState } from '@mediarr/shared';
import { createFsOps } from '../download-import/fsops.js';
import { createFsGate, FsGateError, type FsGate } from '../media-files/fs-gate.js';
import { createRootFolderMonitor } from '../root-folders/monitor.js';
import { createLibraryScanner, STOPPED_BY_ADMIN, type ScanRequest } from './scanner.js';
import type { LibraryScanStore, ScanRootFolder } from './store.js';
import {
  createMemoryStore,
  createPostgresStore,
  openTestDatabase,
  type TestStore,
} from './test-stores.js';
import { ScanAborted } from './walk.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

/** Root bypasses permission bits, so these cases would prove nothing. */
const runningAsRoot = process.getuid?.() === 0;
const databaseUrl = process.env.TEST_DATABASE_URL;
/** As on macOS; Linux has it on network shares and FAT only. */
const ignoresCase = existsSync(import.meta.filename.toUpperCase());
/** macOS creates no file whose name is not UTF-8. */
const refusesOddNames = process.platform === 'darwin';

let database: Awaited<ReturnType<typeof openTestDatabase>> | undefined;
beforeAll(async () => {
  if (databaseUrl !== undefined) database = await openTestDatabase(databaseUrl);
}, 60_000);
afterAll(() => database?.close());

const STORES: Array<[string, (db: MediarrDb | undefined) => Promise<TestStore>]> = [
  ['memory', async () => createMemoryStore()],
];
if (databaseUrl !== undefined) STORES.push(['Postgres', (db) => createPostgresStore(db!)]);

describe.each(STORES)('library scanner with %s', (_name, openStore) => {
  let base: string;
  let root: string;
  let test: TestStore;
  let folder: ScanRootFolder;
  let gate: FsGate;
  /** Every scan is a minute after the one before. */
  let clock: number;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'mediarr-scan-'));
    root = join(base, 'media');
    await mkdir(root);
    test = await openStore(database?.db);
    folder = await test.addRootFolder({ moduleId: 'movies', path: root });
    gate = createFsGate();
    clock = Date.UTC(2026, 11, 27);
  });
  afterEach(() => rm(base, { recursive: true, force: true }));

  async function put(path: string, content = path, under = root): Promise<void> {
    await mkdir(dirname(join(under, path)), { recursive: true });
    await writeFile(join(under, path), content);
  }

  function scanner(store: LibraryScanStore = test.store, usedGate = gate) {
    return createLibraryScanner({
      store,
      gate: usedGate,
      monitor: createRootFolderMonitor({ gate: usedGate }),
      now: () => new Date(clock),
    });
  }

  async function scan(request: Partial<ScanRequest> = {}, by = scanner()) {
    clock += 60_000;
    return by.scan({ rootFolderId: folder.id, ...request }, new AbortController().signal);
  }

  const paths = async () => (await test.rows()).map(({ path }) => path);
  const rowAt = async (path: string) => {
    const row = (await test.rows()).find((file) => file.path === path);
    if (row === undefined) throw new Error(`no row for ${path}`);
    return row;
  };
  const many = (count: number, prefix = 'Film') =>
    Promise.all(Array.from({ length: count }, (_, n) => put(`${prefix} ${n}/${prefix} ${n}.mkv`)));

  it('records the files of the module with what is on the disk', async () => {
    await put('Heat (1995)/Heat.mkv', 'heat');
    await put('Heat (1995)/Heat.nfo');
    await put('Heat (1995)/cover.jpg');
    await utimes(join(root, 'Heat (1995)/Heat.mkv'), 1_000_000, 1_000_000.1237);
    const result = await scan();
    expect(result).toMatchObject({ reason: null, counts: { files: 1, added: 1, missing: 0 } });
    const stats = await stat(join(root, 'Heat (1995)/Heat.mkv'), { bigint: true });
    expect(await test.rows()).toEqual([
      expect.objectContaining({
        rootFolderId: folder.id,
        module: 'movies',
        path: 'Heat (1995)/Heat.mkv',
        size: 4,
        modifiedAt: new Date(1_000_000_123),
        inode: String(stats.ino),
        device: String(stats.dev),
        state: 'new',
        reason: null,
        firstSeenAt: new Date(clock),
        lastSeenAt: new Date(clock),
        missingSince: null,
        goneAt: null,
      }),
    ]);
    expect(await test.store.scans()).toMatchObject([
      { status: 'completed', reason: null, files: 1, added: 1, completedAt: new Date(clock) },
    ]);
  });

  it('recognizes a file an import recorded, and adds it not a second time (#639)', async () => {
    await put('Heat (1995)/Heat.mkv', 'heat');
    // The facts the import's link step records: createFsOps reads them the
    // way the scanner's walk does, so the row it writes is the row the scan
    // recognizes — the file is added not a second time.
    const placed = await createFsOps().facts(join(root, 'Heat (1995)/Heat.mkv'));
    if (placed === null) {
      throw new Error('the placed file must have facts');
    }
    const fileId = await test.store.recordPlaced(
      {
        rootFolderId: folder.id,
        module: 'movies',
        path: 'Heat (1995)/Heat.mkv',
        ...placed,
      },
      new Date(clock),
    );
    await test.store.setPlacedState(fileId, 'identified', null);

    const result = await scan();

    expect(result).toMatchObject({
      reason: null,
      counts: { files: 1, added: 0, changed: 0, moved: 0, restored: 0, missing: 0 },
    });
    expect(await paths()).toEqual(['Heat (1995)/Heat.mkv']);
    expect(await rowAt('Heat (1995)/Heat.mkv')).toMatchObject({
      id: fileId,
      state: 'identified',
      reason: null,
      size: 4,
    });
  });

  it('writes nothing for an unchanged library, whatever order the names are in', async () => {
    // A slash sorts after a space, a minus and a dot, but before letters.
    // Where the disk ignores case, `A` would be the folder `a`.
    const names = ['a/x.mkv', 'a-b/x.mkv', 'a b.mkv', 'a.mkv', 'ab/x.mkv', ignoresCase ? 'B/x.mkv' : 'A/x.mkv',
      'é/x.mkv', 'z/x.mkv', '\u{1F600}/x.mkv', '\uFF5E/x.mkv', 'a/b/x.mkv', 'a/b.mkv', "o'\\%_.mkv"];
    for (const path of names) await put(path);
    await scan();
    const before = await test.rows();
    const writes: string[] = [];
    const watched: LibraryScanStore = {
      ...test.store,
      insert: async (files, at) => (files.length > 0 && writes.push('insert'), test.store.insert(files, at)),
      update: async (files, at) => (files.length > 0 && writes.push('update'), test.store.update(files, at)),
    };
    const result = await scan({}, scanner(watched));
    expect(result?.counts).toEqual({
      files: 13, added: 0, changed: 0, moved: 0, restored: 0, missing: 0, unreadable: 0,
    });
    expect(writes).toEqual([]);
    expect(await test.rows()).toEqual(before);
  });

  it('changes no file and no time', async () => {
    await put('Film/Film.mkv');
    const times = async () => {
      const { mtimeNs, atimeNs, ctimeNs } = await stat(join(root, 'Film/Film.mkv'), { bigint: true });
      return { mtimeNs, atimeNs, ctimeNs, folder: (await stat(join(root, 'Film'), { bigint: true })).mtimeNs };
    };
    const before = await times();
    await scan();
    expect(await times()).toEqual(before);
    expect(await readdir(join(root, 'Film'))).toEqual(['Film.mkv']);
  });

  it('keeps the row of a replaced file, and looks again at one it could not identify', async () => {
    await put('Heat.mkv', 'old');
    await put('Odd.mkv', 'old');
    await scan();
    const [heat, odd] = await test.rows();
    await test.setState(heat!.id, 'identified');
    await test.setState(odd!.id, 'unidentified');
    await scan();
    expect((await rowAt('Odd.mkv')).state).toBe('unidentified');
    await put('Heat.mkv', 'better');
    await put('Odd.mkv', 'better');
    expect((await scan())?.counts).toMatchObject({ changed: 2, added: 0, missing: 0 });
    expect(await rowAt('Heat.mkv')).toMatchObject({ id: heat!.id, size: 6, state: 'identified' });
    expect(await rowAt('Odd.mkv')).toMatchObject({ id: odd!.id, size: 6, state: 'new' });
  });

  describe('files that moved', () => {
    it('keep their row when a folder is renamed, before or after its old place', async () => {
      await many(30, 'M');
      await scan();
      const before = new Map((await test.rows()).map(({ id, path }) => [path, id]));
      await test.setState(before.get('M 3/M 3.mkv')!, 'identified');
      for (let n = 0; n < 30; n += 1) {
        await rename(join(root, `M ${n}`), join(root, `${n % 2 === 0 ? 'A' : 'Z'} ${n}`));
      }
      expect(await scan()).toMatchObject({
        reason: null,
        counts: { files: 30, moved: 30, added: 0, missing: 0 },
      });
      expect((await rowAt('Z 3/M 3.mkv'))).toMatchObject({
        id: before.get('M 3/M 3.mkv'),
        state: 'identified',
      });
      expect(new Set((await test.rows()).map(({ id }) => id))).toEqual(new Set(before.values()));
      expect((await scan())?.counts).toMatchObject({ moved: 0, added: 0, missing: 0 });
    });

    it('are found by size and name when the inode is another one', async () => {
      await put('Old/Film.mkv', 'same');
      await scan();
      const { id } = await rowAt('Old/Film.mkv');
      // The copy exists before the original is deleted, so it has a new inode.
      await put('New/Film.mkv', 'same');
      await rm(join(root, 'Old'), { recursive: true });
      expect((await scan())?.counts).toMatchObject({ moved: 1, added: 0, missing: 0 });
      expect((await rowAt('New/Film.mkv')).id).toBe(id);
    });

    it('are not guessed: a copy, a hard link and an unclear match get their own row', async () => {
      await put('A/Film.mkv', 'same');
      await put('B/Film.mkv', 'same');
      await scan();
      await put('Copy/Film.mkv', 'same');
      await link(join(root, 'A/Film.mkv'), join(root, 'Linked.mkv'));
      expect((await scan())?.counts).toMatchObject({ moved: 0, added: 2, missing: 0 });
      await put('Third/Film.mkv', 'same');
      for (const name of ['A', 'B', 'Copy']) await rm(join(root, name), { recursive: true });
      expect((await scan())?.counts).toMatchObject({ moved: 0, added: 1, missing: 3 });
    });

    it('are not mixed up with a new file that got the inode of a deleted one', async () => {
      await put('Old.mkv', 'old');
      await scan();
      const old = await rowAt('Old.mkv');
      await rm(join(root, 'Old.mkv'));
      await put('New.mkv', 'something else');
      const { ino } = await stat(join(root, 'New.mkv'), { bigint: true });
      const rows = await test.rows();
      await test.store.update(
        rows.map((row) => ({ ...row, readState: row.state, reason: null, inode: String(ino) })),
        old.lastSeenAt,
      );
      expect((await scan())?.counts).toMatchObject({ moved: 0, added: 1, missing: 1 });
    });

    it('are not mixed up with a file of another title that has the same name and size', async () => {
      // As the parts of DVDs, which are all cut at the same size.
      const [old, other] = ['A/VIDEO_TS/VTS_01_1.VOB', 'B/VIDEO_TS/VTS_01_1.VOB'];
      await put(old, 'part');
      await utimes(join(root, old), 1_000_000, 1_000_000);
      await put('Film.mkv');
      await scan();
      const { id } = await rowAt(old);
      await test.setState(id, 'identified');
      await rm(join(root, 'A'), { recursive: true });
      await put(other, 'trap');
      expect((await scan())?.counts).toMatchObject({ moved: 0, added: 1, missing: 1 });
      expect(await rowAt(other)).toMatchObject({ state: 'new' });
      expect(await rowAt(old)).toMatchObject({ id, state: 'identified' });
      // Nor when it also got the inode, or once the old one is gone.
      await scan();
      await rm(join(root, 'B'), { recursive: true });
      await put('C/VIDEO_TS/VTS_01_1.VOB', 'disc');
      await utimes(join(root, 'C/VIDEO_TS/VTS_01_1.VOB'), 2_000_000, 2_000_000);
      const { ino } = await stat(join(root, 'C/VIDEO_TS/VTS_01_1.VOB'), { bigint: true });
      const gone = await rowAt(old);
      await test.store.update(
        [{ ...gone, readState: gone.state, reason: null, inode: String(ino) }],
        gone.lastSeenAt,
      );
      expect((await scan())?.counts).toMatchObject({ moved: 0, added: 1 });
      expect((await rowAt(old)).id).toBe(id);
    });

    it.runIf(ignoresCase)('keep their row when only the case of a name changes', async () => {
      await put('film/film.mkv');
      await put('Other.mkv');
      await scan();
      const { id } = await rowAt('film/film.mkv');
      await test.setState(id, 'identified');
      await rename(join(root, 'film'), join(root, 'Film'));
      await rename(join(root, 'Film/film.mkv'), join(root, 'Film/Film.mkv'));
      expect((await scan())?.counts).toMatchObject({ files: 2, moved: 1, added: 0, missing: 0 });
      expect(await rowAt('Film/Film.mkv')).toMatchObject({ id, state: 'identified' });
      expect((await scan())?.counts).toMatchObject({ moved: 0, added: 0, missing: 0 });
    });

    it('keep their row in another root folder of the module', async () => {
      const second = await test.addRootFolder({ moduleId: 'movies', path: join(base, 'more') });
      await put('Film.mkv');
      await put('Other.mkv');
      await mkdir(second.path);
      await scan();
      const { id } = await rowAt('Film.mkv');
      await rename(join(root, 'Film.mkv'), join(second.path, 'Film.mkv'));
      expect((await scan({ rootFolderId: second.id }))?.counts).toMatchObject({ moved: 1, added: 0 });
      expect(await rowAt('Film.mkv')).toMatchObject({ id, rootFolderId: second.id });
      expect((await scan())?.counts).toMatchObject({ files: 1, missing: 0 });
    });
  });

  describe('files that are not there', () => {
    it('are missing at once, gone after a second scan, and come back', async () => {
      await many(3);
      await scan();
      const seen = new Date(clock);
      await scan();
      const lastCompleted = new Date(clock);
      await rename(join(root, 'Film 1'), join(base, 'away'));
      expect((await scan())?.counts).toMatchObject({ files: 2, missing: 1 });
      const missingSince = new Date(clock);
      expect(await rowAt('Film 1/Film 1.mkv')).toMatchObject({
        firstSeenAt: seen, lastSeenAt: lastCompleted, missingSince, goneAt: null,
      });
      expect((await scan())?.counts.missing).toBe(0);
      const gone = await rowAt('Film 1/Film 1.mkv');
      expect(gone).toMatchObject({ missingSince, goneAt: new Date(clock) });
      await scan();
      expect(await rowAt('Film 1/Film 1.mkv')).toEqual(gone);
      await rename(join(base, 'away'), join(root, 'Film 1'));
      expect((await scan())?.counts).toMatchObject({ restored: 1, added: 0, changed: 0 });
      expect(await rowAt('Film 1/Film 1.mkv')).toMatchObject({
        id: gone.id, missingSince: null, goneAt: null,
      });
    });

    it('are not marked when too many are gone, until an admin confirms that number', async () => {
      await many(40);
      await scan();
      const before = await test.rows();
      for (let n = 0; n < 11; n += 1) await rm(join(root, `Film ${n}`), { recursive: true });
      expect(await scan()).toMatchObject({ reason: 'many_missing', counts: { missing: 11 } });
      expect(await test.rows()).toEqual(before);
      expect(await test.store.scans()).toMatchObject([
        { status: 'stopped', reason: 'many_missing', missing: 11 },
      ]);
      // One more is gone than was confirmed.
      await rm(join(root, 'Film 11'), { recursive: true });
      expect(await scan({ confirmedMissing: 11 })).toMatchObject({ reason: 'many_missing' });
      expect(await scan({ confirmedMissing: 12 })).toMatchObject({
        reason: null, counts: { missing: 12 },
      });
      expect((await test.rows()).filter(({ missingSince }) => missingSince !== null)).toHaveLength(12);
    });

    it.each([
      ['an empty folder', 'folder_empty', async () => {
        await rm(root, { recursive: true });
        await mkdir(root);
        await mkdir(join(root, 'lost+found'));
      }],
      ['a folder that is not there', 'folder_not_found', () => rm(root, { recursive: true })],
      ['a file in its place', 'folder_not_a_directory', async () => {
        await rm(root, { recursive: true });
        await writeFile(root, '');
      }],
    ] as const)('are not marked for %s', async (_case, reason, breakIt) => {
      await many(3);
      await scan();
      const before = await test.rows();
      await breakIt();
      expect(await scan()).toMatchObject({ reason });
      expect(await scan()).toMatchObject({ reason });
      expect(await test.rows()).toEqual(before);
    });

    it('can all be confirmed for a folder that is really empty', async () => {
      await many(2);
      await scan();
      for (const name of await readdir(root)) await rm(join(root, name), { recursive: true });
      expect(await scan()).toMatchObject({ reason: 'folder_empty', counts: { missing: 2 } });
      expect(await scan({ confirmedMissing: 2 })).toMatchObject({ reason: null });
      expect(await scan()).toMatchObject({ reason: null, counts: { files: 0, missing: 0 } });
    });

    it.skipIf(runningAsRoot)('are not marked where the server has no permission', async () => {
      await put('Closed/Film.mkv');
      await put('NoSearch/Film.mkv', 'other');
      await put('Open.mkv');
      await scan();
      const before = await test.rows();
      await chmod(join(root, 'Closed'), 0o000);
      await chmod(join(root, 'NoSearch'), 0o400);
      expect(await scan()).toMatchObject({
        reason: null, counts: { files: 1, missing: 0, unreadable: 2 },
      });
      expect(await test.rows()).toEqual(before);
      await chmod(root, 0o000);
      expect(await scan()).toMatchObject({ reason: 'folder_no_permission' });
      await chmod(root, 0o755);
      await chmod(join(root, 'Closed'), 0o755);
      await chmod(join(root, 'NoSearch'), 0o755);
      expect(await test.rows()).toEqual(before);
    });

    /** Does something before the nth filesystem turn of a scan. */
    function gateThat(turn: number, act: () => Promise<void>): FsGate {
      let turns = 0;
      return {
        async run(path, task, options) {
          turns += 1;
          if (turns === turn) await act();
          return gate.run(path, task, options);
        },
      };
    }

    it('are not marked when the disk goes away during the scan, at any moment', async () => {
      await many(3);
      await scan();
      const before = await test.rows();
      const away = join(base, 'disk');
      const reasons = new Set<string | null | undefined>();
      let turns = 0;
      const counting: FsGate = {
        run: (path, task, options) => ((turns += 1), gate.run(path, task, options)),
      };
      await scan({}, scanner(test.store, counting));
      expect(turns).toBeGreaterThan(8);
      for (const leavesFolder of [true, false]) {
        for (let turn = 1; turn <= turns; turn += 1) {
          const broken = gateThat(turn, async () => {
            await rename(root, away);
            if (leavesFolder) await mkdir(root);
          });
          const result = await scan({}, scanner(test.store, broken));
          reasons.add(result?.reason);
          await rm(root, { recursive: true, force: true });
          await rename(away, root);
          expect(await test.rows(), `turn ${turn}`).toEqual(before);
        }
      }
      expect(reasons).toEqual(new Set(['folder_empty', 'folder_changed', 'folder_not_found']));
    });

    it('are not marked when the disk stops answering', async () => {
      await many(3);
      await scan();
      const before = await test.rows();
      for (const [code, reason] of [
        ['unresponsive', 'folder_unresponsive'],
        ['busy', 'folder_not_checked'],
      ] as const) {
        const dead = gateThat(6, () => Promise.reject(new FsGateError(code)));
        expect(await scan({}, scanner(test.store, dead))).toMatchObject({
          reason, counts: { missing: 0 },
        });
      }
      expect(await test.rows()).toEqual(before);
    });

    it('are not files that were imported while the scan ran', async () => {
      await put('Film.mkv');
      await scan();
      let imported = false;
      const store: LibraryScanStore = {
        ...test.store,
        // After the walk saw the folder without it, before the scan ends.
        async *files(...args) {
          yield* test.store.files(...args);
          if (imported) return;
          imported = true;
          await test.store.insert(
            [{ rootFolderId: folder.id, module: 'movies', path: 'Zoo.mkv', size: 1, modifiedAt: new Date(0),
              inode: '1', device: '1', state: 'identified', reason: null }],
            new Date(clock),
          );
          yield* (async function* () {
            for await (const row of test.store.files(...args)) if (row.path === 'Zoo.mkv') yield row;
          })();
        },
      };
      await scan({}, scanner(store));
      expect(await rowAt('Zoo.mkv')).toMatchObject({ missingSince: null, state: 'identified' });
    });
  });

  it('leaves out hidden, system, unfinished and ignored files, samples and extras', async () => {
    const kept = ['Extras/Season 1/Extras S01E01.mkv', 'Film/Film.mkv', 'Film/The Free Sample.mkv'];
    for (const path of [
      ...kept,
      '.hidden/x.mkv', 'Film/._Film.mkv', '@eaDir/x.mkv', 'Film/@eaDir/x.mkv', '#recycle/x.mkv',
      '$RECYCLE.BIN/x.mkv', '_UNPACK_Film/x.mkv', 'Film/Film.mkv.part', 'Film/Part.mkv',
      'Film/Part.mkv.aria2', 'Film/.mediarr-1.partial', 'Ignored/deep/x.mkv',
      'Film/Sample/x.mkv', 'Film/film-sample.mkv', 'Film/sample.mkv', 'Film/Trailers/x.mkv',
      'Film/Film-trailer.mkv', 'Film/Extras/x.mkv', 'Film/Behind The Scenes/x.mkv',
      'Film/Cut-deleted.mkv',
    ]) {
      await put(path);
    }
    await put('Ignored/.ignore', '');
    await scan();
    expect(await paths()).toEqual(kept);
  });

  it('skips a folder for an empty .ignore only: Jellyfin reads patterns from the others', async () => {
    await put('.ignore', '*-behindthescenes.mkv\n');
    await put('Film/Film.mkv');
    await put('Line/.ignore', '\r\n');
    await put('Line/x.mkv');
    await scan();
    expect(await paths()).toEqual(['Film/Film.mkv']);
  });

  it('keeps titles that end in a word for extras, but not next to another video', async () => {
    const kept = ['Big/the-big-short.mkv', 'Both/Both.mkv', 'Flat.mkv', 'the-interview.mkv'];
    for (const path of [...kept, 'Both/cast-interview.mkv', 'Flat-short.mkv', 'Only/x-featurette.mkv']) {
      await put(path);
    }
    await scan();
    expect(await paths()).toEqual(kept);
    folder = await test.addRootFolder({ moduleId: 'tv', path: join(base, 'tv') });
    await put('Show/show-s01e01-pilot.mkv', 'x', folder.path);
    await put('Show/show-s01e02-the-interview.mkv', 'xx', folder.path);
    await put('Show/show-s01e01-pilot-clip.mkv', 'xxx', folder.path);
    expect((await scan())?.counts.files).toBe(2);
    expect(await paths()).toContain('Show/show-s01e02-the-interview.mkv');
  });

  it('records comics and older e-books in a folder for books', async () => {
    folder = await test.addRootFolder({ moduleId: 'books', path: join(base, 'books') });
    for (const path of ['A/One.cbz', 'A/Two.djvu', 'A/Three.epub', 'A/cover.jpg']) {
      await put(path, path, folder.path);
    }
    await scan();
    expect(await paths()).toEqual(['A/One.cbz', 'A/Three.epub', 'A/Two.djvu']);
  });

  it('keeps music that is called a sample or a trailer', async () => {
    folder = await test.addRootFolder({ moduleId: 'music', path: join(base, 'music') });
    await put('Artist/Samples/01 - Trailer.flac', 'x', folder.path);
    await put('Artist/Samples/film.mkv', 'x', folder.path);
    await scan();
    expect(await paths()).toEqual(['Artist/Samples/01 - Trailer.flac']);
  });

  it('follows symlinks only within the root folder, and ends in a loop', async () => {
    await put('outside/Film.mkv', 'x', base);
    await put('.pool/Pooled.mkv');
    await put('Films/Film.mkv');
    await symlink(join(base, 'outside'), join(root, 'Out'));
    await symlink(join(base, 'outside/Film.mkv'), join(root, 'Out.mkv'));
    await symlink('../../outside', join(root, 'Films/Up'));
    await symlink(join(root, '.pool'), join(root, 'Pool'));
    await symlink('../.pool/Pooled.mkv', join(root, 'Films/Linked.mkv'));
    await symlink(root, join(root, 'Films/Loop'));
    await symlink('Self', join(root, 'Self'));
    await symlink('nowhere.mkv', join(root, 'Broken.mkv'));
    // Each links to the other: a walk that follows both never ends.
    await put('L1/One.mkv');
    await put('L2/Two.mkv');
    await symlink('../L2', join(root, 'L1/to2'));
    await symlink('../L1', join(root, 'L2/to1'));
    await scan();
    expect(await paths()).toEqual([
      'Films/Film.mkv', 'Films/Linked.mkv', 'L1/One.mkv', 'L1/to2/Two.mkv',
      'L2/Two.mkv', 'L2/to1/One.mkv', 'Pool/Pooled.mkv',
    ]);
    // The root folder may be a link itself.
    await symlink(root, join(base, 'linked'));
    folder = await test.addRootFolder({ moduleId: 'movies', path: join(base, 'linked') });
    expect((await scan())?.counts.files).toBe(7);
  });

  it.skipIf(refusesOddNames)('records names that are not UTF-8, line breaks and long paths without stopping', async () => {
    const odd = (bytes: number[]) =>
      Buffer.concat([Buffer.from(`${root}/`), Buffer.from(bytes), Buffer.from('.mkv')]);
    await writeFile(odd([0x41, 0xe9]), '1');
    await writeFile(odd([0x41, 0xe8, 0xf0, 0x9f, 0x98, 0x80]), '22');
    await put('line\nbreak\t.mkv');
    await put('\uFEFFmark.mkv');
    // More than the index of the table can hold.
    await put(`${Array.from({ length: 10 }, () => 'x'.repeat(230)).join('/')}/Film.mkv`);
    expect(await scan()).toMatchObject({ reason: null, counts: { added: 4, unreadable: 1 } });
    expect((await test.rows()).map(({ path, state, reason }) => [path, state, reason])).toEqual([
      ['A\uFFFDE8\u{1F600}.mkv', 'unidentified', 'name_not_utf8'],
      ['A\uFFFDE9.mkv', 'unidentified', 'name_not_utf8'],
      ['line\nbreak\t.mkv', 'new', null],
      ['\uFEFFmark.mkv', 'new', null],
    ]);
    const before = await test.rows();
    await scan();
    expect(await test.rows()).toEqual(before);
    // A copy of the same name must not take the row of a file that is there.
    await mkdir(join(root, 'Copy'));
    const copy = Buffer.concat([Buffer.from(`${root}/Copy/A`), Buffer.from([0xe9]), Buffer.from('.mkv')]);
    await writeFile(copy, '1');
    expect((await scan())?.counts).toMatchObject({ moved: 0, added: 1, missing: 0 });
    expect((await scan())?.counts).toMatchObject({ moved: 0, added: 0, missing: 0 });
    await rm(copy);
    await scan();
    await rename(odd([0x41, 0xe9]), join(root, 'Aé.mkv'));
    expect((await scan())?.counts).toMatchObject({ moved: 1, added: 0 });
    expect(await rowAt('Aé.mkv')).toMatchObject({ state: 'new', reason: null });
  });

  describe('a scan of one folder', () => {
    it('touches nothing else and is not the latest scan of the root folder', async () => {
      await put('Show/S01/a.mkv');
      await put('Show/S01/b.mkv');
      await put('Show/S010/a.mkv', 'c');
      await put('Show/z.mkv');
      await scan();
      const latest = await test.store.scans();
      await rm(join(root, 'Show/S01/a.mkv'));
      await rm(join(root, 'Show/S010/a.mkv'));
      await put('Show/S01/sub/new.mkv');
      await put('Show/new.mkv');
      expect(await scan({ folder: 'Show/S01' })).toMatchObject({
        reason: null, counts: { files: 2, added: 1, missing: 1 },
      });
      expect((await rowAt('Show/S010/a.mkv')).missingSince).toBeNull();
      expect(await paths()).not.toContain('Show/new.mkv');
      expect(await test.store.scans()).toEqual(latest);
      await rm(join(root, 'Show/S01'), { recursive: true });
      expect(await scan({ folder: 'Show/S01' })).toMatchObject({ reason: null, counts: { missing: 2 } });
    });

    it('keeps to the rules for the folders above it', async () => {
      await put('Hidden/.ignore', '');
      await put('Hidden/Show/a.mkv');
      await put('outside/Show/a.mkv', 'x', base);
      await symlink(join(base, 'outside'), join(root, 'Out'));
      for (const path of ['Hidden/Show', 'Out/Show', '../outside', '..']) {
        expect((await scan({ folder: path }))?.counts.files).toBe(0);
      }
    });

    it('marks nothing when the disk is not there', async () => {
      await put('Show/a.mkv');
      await scan();
      await rm(join(root, 'Show'), { recursive: true });
      expect(await scan({ folder: 'Show' })).toMatchObject({ reason: 'folder_empty' });
      expect((await rowAt('Show/a.mkv')).missingSince).toBeNull();
    });
  });

  it('carries on after it was cut off, without leftovers', async () => {
    await many(5);
    clock += 60_000;
    const shutdown = new AbortController();
    let turns = 0;
    const stopping: FsGate = {
      run: (path, task, options) => {
        turns += 1;
        if (turns === 7) shutdown.abort();
        return gate.run(path, task, options);
      },
    };
    await expect(
      scanner(test.store, stopping).scan({ rootFolderId: folder.id }, shutdown.signal),
    ).rejects.toThrow(ScanAborted);
    expect(await test.store.scans()).toMatchObject([{ status: 'running' }]);
    expect(await scan()).toMatchObject({ reason: null, counts: { files: 5, missing: 0 } });
    expect(await paths()).toHaveLength(5);
  });

  it('ends when an admin stops it, and marks nothing as missing (#645)', async () => {
    await many(5);
    await scan();
    const before = (await test.store.scans())[0]!.completedAt;
    clock += 60_000;
    await rm(join(root, 'Film 0'), { recursive: true });
    const stop = new AbortController();
    const progress: Array<{ checked: number; total: number | null }> = [];
    const result = await scanner(test.store).scan(
      { rootFolderId: folder.id },
      stop.signal,
      (now) => {
        progress.push(now);
        // The last file: only the marking is left to do.
        if (now.checked === 4) stop.abort(STOPPED_BY_ADMIN);
      },
    );
    expect(result).toMatchObject({ reason: 'stopped_by_admin', counts: { missing: 0 } });
    expect(progress.at(0)).toEqual({ checked: 0, total: 5 });
    expect(progress.at(-1)).toEqual({ checked: 4, total: 5 });
    expect(await test.store.scans()).toMatchObject([
      { status: 'stopped', reason: 'stopped_by_admin', completedAt: before },
    ]);
    expect((await test.rows()).filter(({ missingSince }) => missingSince !== null)).toEqual([]);
    expect(await test.store.fileCounts()).toEqual(
      new Map([[folder.id, { identified: 0, unidentified: 0, ignored: 0, new: 5 }]]),
    );
  });

  it('ends what is stored of a scan that was cut off, and nothing else (#645)', async () => {
    await scan();
    const [completed] = await test.store.scans();
    await test.store.endCutOff(folder.id, new Date(clock));
    expect(await test.store.scans()).toEqual([completed]);
    await test.store.begin(folder.id, new Date(clock));
    await test.store.endCutOff(folder.id, new Date(clock));
    expect(await test.store.scans()).toMatchObject([
      { status: 'stopped', reason: 'stopped_by_admin', completedAt: completed!.completedAt },
    ]);
  });

  it('notices that the root folder was edited or removed in the meantime', async () => {
    await many(2);
    await scan();
    await rm(join(root, 'Film 0'), { recursive: true });
    const during = (act: () => Promise<void>): LibraryScanStore => ({
      ...test.store,
      countPresent: async (id) => (await act(), test.store.countPresent(id)),
    });
    expect(
      await scan({}, scanner(during(() => test.editRootFolder(folder.id, { path: `${root}2` })))),
    ).toMatchObject({ reason: 'folder_changed' });
    expect((await rowAt('Film 0/Film 0.mkv')).missingSince).toBeNull();
    await test.editRootFolder(folder.id, { path: root });
    await put('New.mkv');
    expect(await scan({}, scanner(during(() => test.removeRootFolder(folder.id))))).toBeNull();
    expect(await scan()).toBeNull();
  });

  it('does not undo what became of a file that is back, before that is written (#521)', async () => {
    // An empty root folder would not mark anything.
    await put('Alien.mkv');
    await put('Heat.mkv');
    await put('Dune.mkv');
    await scan();
    for (const path of ['Heat.mkv', 'Dune.mkv']) {
      await test.setState((await rowAt(path)).id, 'identified');
      await rename(join(root, path), join(base, path));
    }
    await scan();
    await scan();
    expect((await rowAt('Heat.mkv')).goneAt).not.toBeNull();
    for (const path of ['Heat.mkv', 'Dune.mkv']) await rename(join(base, path), join(root, path));
    // The title of the one is removed after the scan read its row.
    const { id } = await rowAt('Heat.mkv');
    await scan(
      {},
      scanner({
        ...test.store,
        update: async (files, seenAt) => {
          if (files.length > 0) await test.setState(id, 'new');
          await test.store.update(files, seenAt);
        },
      }),
    );
    expect(await rowAt('Heat.mkv')).toMatchObject({ state: 'new', goneAt: null });
    expect(await rowAt('Dune.mkv')).toMatchObject({ state: 'identified', goneAt: null });
  });

  it('starts over with files whose root folder changed its module, except ignored ones', async () => {
    await put('a.mkv');
    await put('b.mkv');
    await scan();
    const [a, b] = await test.rows();
    await test.setState(a!.id, 'identified');
    await test.store.setPlacedState(b!.id, 'unidentified', 'no_tracked_match');
    await test.setState(b!.id, 'ignored');
    await test.editRootFolder(folder.id, { moduleId: 'tv' });
    await scan();
    expect(await test.rows()).toMatchObject([
      { id: a!.id, module: 'tv', state: 'new' },
      // Its reason was one of the old module, and would decide what it is
      // once it is no longer ignored (#645).
      { id: b!.id, module: 'tv', state: 'ignored', reason: null },
    ]);
  });

  it('records an unexpected error and passes it on', async () => {
    await put('a.mkv');
    const store: LibraryScanStore = {
      ...test.store,
      insert: () => Promise.reject(new Error('database is down')),
    };
    await expect(scan({}, scanner(store))).rejects.toThrow('database is down');
    expect(await test.store.scans()).toMatchObject([
      { status: 'stopped', reason: 'internal_error', completedAt: null },
    ]);
  });
});

it('knows a stop reason for every state of a root folder', async () => {
  const test = createMemoryStore();
  const folder = await test.addRootFolder({ moduleId: 'tv', path: '/nowhere' });
  const reasons: Array<[RootFolderState, string]> = [
    ['io_error', 'folder_io_error'],
    ['unresponsive', 'folder_unresponsive'],
    ['unknown', 'folder_not_checked'],
  ];
  for (const [state, reason] of reasons) {
    const scanner = createLibraryScanner({
      store: test.store,
      gate: createFsGate(),
      monitor: { check: async () => ({ state, checkedAt: null }) },
    });
    expect(
      await scanner.scan({ rootFolderId: folder.id }, new AbortController().signal),
    ).toMatchObject({ reason });
  }
});
