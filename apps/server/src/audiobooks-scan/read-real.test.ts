/**
 * The read step of #405 over real files and a real database — the chain
 * the slice owns, file → probe → fold → store, on files that exist:
 * audio generated with ffmpeg (tagged M4A, an M4B with embedded chapters,
 * M4As with OverDrive media markers, one damaged file), sidecars written
 * beside them, through the real probe (#605), the real access (#604),
 * the real grouping (#404), the real store and the real fold. What it
 * proves beyond the unit tests: a file is probed once and cached while
 * it stands, a changed file is probed again alone, a second run of an
 * unchanged library writes nothing, and a file the probe cannot read
 * leaves the book to the files around it.
 *
 * Needs TEST_DATABASE_URL, and ffmpeg for the generated files, as in CI.
 */
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import {
  DEFAULT_AUDIOBOOK_METADATA_PRECEDENCE,
  DEFAULT_AUDIOBOOK_SETTINGS,
  type AudiobookMetadataSource,
} from '@mediarr/shared';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createFileDetailsStore } from '../library-details/store.js';
import { createFileReader } from '../library-details/reader.js';
import { createProbe } from '../library-details/ffprobe.js';
import { injectChapters } from '../library-details/test-chapters.js';
import { createMediaFileAccess } from '../media-files/access.js';
import { createFsGate } from '../media-files/fs-gate.js';
import { storedModifiedAt } from '../media-files/file-time.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { createAudiobookReader } from './reader.js';
import { createAudiobookScanStore } from './store.js';
import { createAudiobookSettingsStore } from './settings.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside the throwaway temp directory */

const databaseUrl = process.env.TEST_DATABASE_URL;
/** CI installs ffmpeg; the generated-file half skips without it, as #605's does. */
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const SIGNAL = new AbortController().signal;

const { audiobooks, audiobookAuthors, audiobookNarrators, audiobookBookAuthors, audiobookBookNarrators, audiobookChapters, audiobookFiles, libraryFiles, rootFolders } = schema;

/** The OverDrive media markers XML, the way the real files carry them (#405). */
const MARKERS = (inner: string) =>
  `<?xml version="1.0" encoding="utf-8"?><OverDriveMediaMarkers>${inner}</OverDriveMediaMarkers>`;

describe.skipIf(databaseUrl === undefined || !hasFfmpeg)('the read step over real files (#405)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let base: string;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    base = await mkdtemp(join(tmpdir(), 'mediarr-audiobook-read-'));
  }, 120_000);
  afterAll(async () => {
    await database?.close();
    await rm(base, { recursive: true, force: true });
  });

  interface TestRoot {
    id: string;
    path: string;
  }

  /** A root folder of its own, on disk and in the table. */
  async function makeRoot(name: string): Promise<TestRoot> {
    const path = join(base, name);
    await mkdir(path, { recursive: true });
    const [row] = await database.db
      .insert(rootFolders)
      .values({ moduleId: 'audiobooks', path })
      .returning();
    return { id: row!.id, path };
  }

  /** Records a file on disk as a library_files row, the way the scanner does (#661). */
  async function record(root: TestRoot, relativePath: string): Promise<string> {
    const stats = await stat(join(root.path, relativePath), { bigint: true });
    const [row] = await database.db
      .insert(libraryFiles)
      .values({
        rootFolderId: root.id,
        module: 'audiobooks',
        path: relativePath,
        size: Number(stats.size),
        modifiedAt: storedModifiedAt(stats),
        inode: String(stats.ino),
        device: String(stats.dev),
      })
      .returning();
    return row!.id;
  }

  /** Writes a real audio file with ffmpeg and records it. */
  async function plantAudio(root: TestRoot, relativePath: string, args: string[]): Promise<string> {
    const absolute = join(root.path, relativePath);
    await mkdir(dirname(absolute), { recursive: true });
    const { status, stderr } = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, absolute]);
    if (status !== 0) throw new Error(String(stderr));
    return record(root, relativePath);
  }

  /** Writes a plain file (a sidecar, a cover, a damaged file) and records it. */
  async function plantFile(root: TestRoot, relativePath: string, content: string): Promise<string> {
    const absolute = join(root.path, relativePath);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
    return record(root, relativePath);
  }

  /**
   * The read step the worker runs (#405): the real details store, the
   * real file reader over the real probe, the one real way to a file,
   * and the real settings store. The warnings are kept for the tests.
   */
  function realReader() {
    const store = createAudiobookScanStore(database.db);
    const fileDetails = createFileDetailsStore(database.db);
    const access = createMediaFileAccess({
      rootFolderStore: createRootFolderStore(database.db),
      gate: createFsGate(),
    });
    const warns: object[] = [];
    const reader = createAudiobookReader({
      store,
      details: fileDetails,
      reader: createFileReader({ store: fileDetails, access, probe: createProbe() }),
      access,
      settings: createAudiobookSettingsStore(database.db),
      logger: { warn: (object: object) => void warns.push(object) },
    });
    return { store, reader, warns };
  }

  async function bookOf(libraryFileId: string) {
    const [row] = await database.db
      .select({ book: audiobooks })
      .from(audiobookFiles)
      .innerJoin(audiobooks, eq(audiobookFiles.bookId, audiobooks.id))
      .where(eq(audiobookFiles.libraryFileId, libraryFileId));
    return row!.book;
  }

  async function chaptersOf(bookId: string) {
    return database.db
      .select({
        chapterOrder: audiobookChapters.chapterOrder,
        startMs: audiobookChapters.startMs,
        endMs: audiobookChapters.endMs,
        title: audiobookChapters.title,
        source: audiobookChapters.source,
      })
      .from(audiobookChapters)
      .where(eq(audiobookChapters.bookId, bookId))
      .orderBy(audiobookChapters.chapterOrder);
  }

  async function creditsOf(bookId: string) {
    const [authors, narrators] = await Promise.all([
      database.db
        .select({ name: audiobookAuthors.name, position: audiobookBookAuthors.position })
        .from(audiobookBookAuthors)
        .innerJoin(audiobookAuthors, eq(audiobookBookAuthors.authorId, audiobookAuthors.id))
        .where(eq(audiobookBookAuthors.bookId, bookId)),
      database.db
        .select({ name: audiobookNarrators.name, position: audiobookBookNarrators.position })
        .from(audiobookBookNarrators)
        .innerJoin(audiobookNarrators, eq(audiobookBookNarrators.narratorId, audiobookNarrators.id))
        .where(eq(audiobookBookNarrators.bookId, bookId)),
    ]);
    return { authors, narrators };
  }

  /** An M4B with an embedded chapter table, the way #605's own fixture makes one. */
  async function plantChatteredM4b(root: TestRoot, relativePath: string, metadata: Record<string, string>): Promise<string> {
    const work = join(base, 'work');
    await mkdir(work, { recursive: true });
    const src = join(work, `${relativePath.replaceAll('/', '-')}.src.mkv`);
    const chapped = join(work, `${relativePath.replaceAll('/', '-')}.chapped.mkv`);
    const source = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=12', src]);
    if (source.status !== 0) throw new Error(String(source.stderr));
    injectChapters(src, chapped, [
      { title: 'Chapter One', startMs: 0, endMs: 4000 },
      { title: 'Chapter Two', startMs: 4000, endMs: 9000 },
      { title: 'Chapter Three', startMs: 9000, endMs: 12000 },
    ]);
    // ffmpeg copies chapters but never creates them: the injected table
    // rides the remux into the M4B, with the tags beside it.
    const args = [
      '-v', 'error', '-y',
      '-i', chapped,
      '-c', 'copy', '-map_chapters', '0',
      '-movflags', 'use_metadata_tags',
    ];
    for (const [key, value] of Object.entries(metadata)) args.push('-metadata', `${key}=${value}`);
    const remuxed = spawnSync('ffmpeg', [...args, '-f', 'mp4', join(root.path, relativePath)]);
    if (remuxed.status !== 0) throw new Error(String(remuxed.stderr));
    return record(root, relativePath);
  }

  it('reads a real M4B\'s tags and chapters into the book', async () => {
    const root = await makeRoot('m4b-book');
    // The folder names one title; the album tag names another — the tags
    // ride the fold after the folder names (#405), so the tags' win.
    const libraryFileId = await plantChatteredM4b(root, 'Old Name.m4b', {
      album: 'The Read Book',
      artist: 'Author One',
      composer: 'Narrator One',
      date: '2020',
    });
    const { store, reader } = realReader();

    const scan = await store.scanRootFolder(root.id, { subtitleFromFolder: false });
    expect(scan).toMatchObject({ files: 1, books: 1, booksAdded: 1 });
    const summary = await reader.readRootFolder(root.id, root.path, SIGNAL);
    expect(summary).toMatchObject({ books: 1, booksUpdated: 1, filesProbed: 1, filesCached: 0, filesFailed: 0 });

    const book = await bookOf(libraryFileId);
    expect(book.title).toBe('The Read Book');
    expect(book.publishDate).toBe('2020-01-01');
    expect(book.publishPrecision).toBe('year');
    // The book's length is the file's, to the container's clock.
    expect(book.durationMs).not.toBeNull();
    expect(book.durationMs!).toBeGreaterThan(11_500);
    expect(book.durationMs!).toBeLessThan(12_500);
    expect(await creditsOf(book.id)).toEqual({
      authors: [{ name: 'Author One', position: 1 }],
      narrators: [{ name: 'Narrator One', position: 1 }],
    });

    // The embedded chapter table, at the times the file carries it (#405).
    const chapters = await chaptersOf(book.id);
    expect(chapters.map(({ title }) => title)).toEqual(['Chapter One', 'Chapter Two', 'Chapter Three']);
    expect(chapters.every(({ source }) => source === 'embedded')).toBe(true);
    const starts = [0, 4000, 9000];
    const ends = [4000, 9000, 12_000];
    chapters.forEach((chapter, index) => {
      // eslint-disable-next-line security/detect-object-injection -- index comes from the iteration over chapters above
      expect(Math.abs(chapter.startMs - (starts[index] ?? 0))).toBeLessThanOrEqual(50);
      // eslint-disable-next-line security/detect-object-injection -- index comes from the iteration over chapters above
      expect(Math.abs(chapter.endMs - (ends[index] ?? 0))).toBeLessThanOrEqual(50);
    });
  });

  it('reads the OverDrive markers of real files, offset across the book', async () => {
    const root = await makeRoot('overdrive-book');
    const markers = MARKERS(
      '<Marker><Name>Part One</Name><Time>0:00.000</Time></Marker>' +
        '<Marker><Name>Part Two</Name><Time>0:02.500</Time></Marker>',
    );
    const args = (extra: string[]) => [
      '-f', 'lavfi', '-i', 'sine=d=5',
      '-movflags', 'use_metadata_tags',
      '-metadata', `OverDrive MediaMarkers=${markers}`,
      '-metadata', 'album=Marked Book',
      ...extra,
    ];
    await plantAudio(root, 'Marked Book/01 - One.m4a', args(['-c:a', 'aac']));
    const second = await plantAudio(root, 'Marked Book/02 - Two.m4a', args(['-c:a', 'aac']));
    const { store, reader } = realReader();

    await store.scanRootFolder(root.id, { subtitleFromFolder: false });
    const summary = await reader.readRootFolder(root.id, root.path, SIGNAL);
    expect(summary).toMatchObject({ filesProbed: 2, filesFailed: 0 });

    const book = await bookOf(second);
    expect(book.title).toBe('Marked Book');
    // The markers are every file's: they ride ahead of embedded chapters,
    // and each file's markers sit behind the lengths before it (#405).
    const chapters = await chaptersOf(book.id);
    expect(chapters.map(({ title, source }) => ({ title, source }))).toEqual([
      { title: 'Part One', source: 'overdrive' },
      { title: 'Part Two', source: 'overdrive' },
      { title: 'Part One', source: 'overdrive' },
      { title: 'Part Two', source: 'overdrive' },
    ]);
    // The second file's markers sit behind the first file's length, and
    // the last end is the book's: the lengths are the files', to the
    // container's clock, so the tolerance is the clock's.
    const starts = [0, 2500, 5000, 7500];
    const ends = [2500, 5000, 7500, 10_000];
    chapters.forEach((chapter, index) => {
      // eslint-disable-next-line security/detect-object-injection -- index comes from the iteration over chapters above
      expect(Math.abs(chapter.startMs - (starts[index] ?? 0))).toBeLessThanOrEqual(300);
      // eslint-disable-next-line security/detect-object-injection -- index comes from the iteration over chapters above
      expect(Math.abs(chapter.endMs - (ends[index] ?? 0))).toBeLessThanOrEqual(300);
    });
    expect(book.durationMs).not.toBeNull();
    expect(book.durationMs!).toBeGreaterThan(9_500);
    expect(book.durationMs!).toBeLessThan(10_500);
  });

  it('lets the sidecar win the fold, and the setting reorder it', async () => {
    const root = await makeRoot('sidecar-book');
    const libraryFileId = await plantAudio(root, 'Tagged Book/01 - One.m4a', [
      '-f', 'lavfi', '-i', 'sine=d=2',
      '-movflags', 'use_metadata_tags',
      '-metadata', 'album=Tag Title',
      '-c:a', 'aac',
    ]);
    await plantFile(root, 'Tagged Book/metadata.json', JSON.stringify({ title: 'Sidecar Title', narrators: ['Sidecar Narrator'] }));
    const { store, reader } = realReader();

    await store.scanRootFolder(root.id, { subtitleFromFolder: false });
    // The default order ends with metadata.json: the person's edit wins.
    await reader.readRootFolder(root.id, root.path, SIGNAL);
    const first = await bookOf(libraryFileId);
    expect(first.title).toBe('Sidecar Title');
    expect((await creditsOf(first.id)).narrators).toEqual([{ name: 'Sidecar Narrator', position: 1 }]);

    // The audio tags last: their album tag wins over the sidecar (#405).
    const settings = createAudiobookSettingsStore(database.db);
    await settings.set({
      ...DEFAULT_AUDIOBOOK_SETTINGS,
      subtitleFromFolder: false,
      metadataPrecedence: [
        ...DEFAULT_AUDIOBOOK_METADATA_PRECEDENCE.filter(
          (source): source is AudiobookMetadataSource => source !== 'audio_tags' && source !== 'metadata_json',
        ),
        'metadata_json',
        'audio_tags',
      ],
    });
    const summary = await reader.readRootFolder(root.id, root.path, SIGNAL);
    expect(summary).toMatchObject({ filesProbed: 0, filesCached: 1 });
    const after = await bookOf(libraryFileId);
    expect(after.title).toBe('Tag Title');
    // The sidecar's narrators stand: the tags name no narrator.
    expect((await creditsOf(after.id)).narrators).toEqual([{ name: 'Sidecar Narrator', position: 1 }]);

    // The setting goes back to its default: the library is the person's,
    // and the tests that follow read with the order an install has (#405).
    await settings.set(DEFAULT_AUDIOBOOK_SETTINGS);
  });

  it('probes a file once, caches it, and writes nothing the second time', async () => {
    const root = await makeRoot('idempotent-book');
    const firstFile = await plantAudio(root, 'Plain Book/01 - One.m4a', [
      '-f', 'lavfi', '-i', 'sine=d=2',
      '-movflags', 'use_metadata_tags',
      '-metadata', 'album=Plain Book',
      '-metadata', 'title=One',
      '-c:a', 'aac',
    ]);
    await plantAudio(root, 'Plain Book/02 - Two.m4a', [
      '-f', 'lavfi', '-i', 'sine=d=3',
      '-movflags', 'use_metadata_tags',
      '-metadata', 'album=Plain Book',
      '-metadata', 'title=Two',
      '-c:a', 'aac',
    ]);
    const { store, reader } = realReader();
    await store.scanRootFolder(root.id, { subtitleFromFolder: false });

    const first = await reader.readRootFolder(root.id, root.path, SIGNAL);
    expect(first).toMatchObject({ books: 1, booksUpdated: 1, filesProbed: 2, filesCached: 0, filesFailed: 0 });
    const bookBefore = await bookOf(firstFile);
    const chaptersBefore = await chaptersOf(bookBefore.id);
    // One chapter per file: the files carry no tables of their own (#405).
    expect(chaptersBefore).toHaveLength(2);

    // The unchanged library: the details stand, the fold says the same,
    // and the store writes nothing (#404's rule, #405).
    const second = await reader.readRootFolder(root.id, root.path, SIGNAL);
    expect(second).toMatchObject({
      books: 1,
      booksUpdated: 0,
      filesProbed: 0,
      filesCached: 2,
      filesFailed: 0,
      chaptersRewritten: 0,
      linksRewritten: 0,
      filesUpdated: 0,
    });
    expect(await bookOf(firstFile)).toEqual(bookBefore);
    expect(await chaptersOf(bookBefore.id)).toEqual(chaptersBefore);
  });

  it('writes nothing across group, read, group, read when the tags differ from the folder name (#405 review)', async () => {
    const root = await makeRoot('rescan-book');
    // The folder names one title; the album tag names another, and the
    // tags ride the fold after the folder names (#405).
    const libraryFileId = await plantAudio(root, 'Folder Name/01 - One.m4a', [
      '-f', 'lavfi', '-i', 'sine=d=2',
      '-movflags', 'use_metadata_tags',
      '-metadata', 'album=Tag Title',
      '-metadata', 'artist=Tag Author',
      '-c:a', 'aac',
    ]);
    const { store, reader } = realReader();

    // The first group seeds the book from the folder name.
    expect(await store.scanRootFolder(root.id, { subtitleFromFolder: false })).toMatchObject({
      books: 1,
      booksAdded: 1,
    });
    // The first read applies what the tags say over the folder name.
    expect(await reader.readRootFolder(root.id, root.path, SIGNAL)).toMatchObject({
      books: 1,
      booksUpdated: 1,
    });
    const afterFirst = await bookOf(libraryFileId);
    expect(afterFirst.title).toBe('Tag Title');
    const creditsFirst = await creditsOf(afterFirst.id);

    // The second group finds the book already there and its file already
    // in it: the folder names no longer seed it, and nothing is written —
    // the grouping used to write every book twice, every scan, and a book
    // whose tags differ from its folder name was rewritten every time
    // (#405 review).
    const secondScan = await store.scanRootFolder(root.id, { subtitleFromFolder: false });
    expect(secondScan).toMatchObject({
      books: 1,
      booksAdded: 0,
      booksUpdated: 0,
      filesAdded: 0,
      filesUpdated: 0,
      linksRewritten: 0,
    });
    expect(await bookOf(libraryFileId)).toEqual(afterFirst);
    expect(await creditsOf(afterFirst.id)).toEqual(creditsFirst);

    // The second read finds the details cached and the fold saying what
    // is already stored: nothing is written either (#404's rule).
    const secondRead = await reader.readRootFolder(root.id, root.path, SIGNAL);
    expect(secondRead).toMatchObject({
      books: 1,
      booksUpdated: 0,
      filesProbed: 0,
      filesCached: 1,
      chaptersRewritten: 0,
      linksRewritten: 0,
      filesUpdated: 0,
    });
    expect(await bookOf(libraryFileId)).toEqual(afterFirst);
  });

  it('re-probes only the file that changed', async () => {
    const root = await makeRoot('changed-book');
    await plantAudio(root, 'Shifting Book/01 - One.m4a', [
      '-f', 'lavfi', '-i', 'sine=d=2',
      '-movflags', 'use_metadata_tags',
      '-metadata', 'album=Shifting Book',
      '-c:a', 'aac',
    ]);
    const changed = await plantAudio(root, 'Shifting Book/02 - Two.m4a', [
      '-f', 'lavfi', '-i', 'sine=d=3',
      '-movflags', 'use_metadata_tags',
      '-metadata', 'album=Shifting Book',
      '-c:a', 'aac',
    ]);
    const { store, reader } = realReader();
    await store.scanRootFolder(root.id, { subtitleFromFolder: false });
    const first = await reader.readRootFolder(root.id, root.path, SIGNAL);
    expect(first).toMatchObject({ filesProbed: 2 });
    const book = await bookOf(changed);
    const lengthBefore = book.durationMs!;

    // The second file grows on disk, and the scanner records the change
    // the way it does (#661): a new size and modification time.
    const args = ['-f', 'lavfi', '-i', 'sine=d=5', '-movflags', 'use_metadata_tags', '-metadata', 'album=Shifting Book', '-c:a', 'aac'];
    const absolute = join(root.path, 'Shifting Book/02 - Two.m4a');
    const regenerated = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, absolute]);
    if (regenerated.status !== 0) throw new Error(String(regenerated.stderr));
    const stats = await stat(absolute, { bigint: true });
    await database.db
      .update(libraryFiles)
      .set({ size: Number(stats.size), modifiedAt: storedModifiedAt(stats) })
      .where(eq(libraryFiles.id, changed));

    const second = await reader.readRootFolder(root.id, root.path, SIGNAL);
    expect(second).toMatchObject({ filesProbed: 1, filesCached: 1 });
    const after = await bookOf(changed);
    expect(after.durationMs).not.toBeNull();
    expect(after.durationMs!).toBeGreaterThan(lengthBefore);
  });

  it('goes on with a file the probe cannot read', async () => {
    const root = await makeRoot('damaged-book');
    const goodFile = await plantAudio(root, 'Half Damaged/01 - One.m4a', [
      '-f', 'lavfi', '-i', 'sine=d=2',
      '-movflags', 'use_metadata_tags',
      '-metadata', 'album=Half Damaged',
      '-c:a', 'aac',
    ]);
    // A file named like audio that holds none of it: the probe answers a
    // static error, and the book goes on without that file (#405).
    await plantFile(root, 'Half Damaged/02 - Two.mp3', 'not audio at all');
    const { store, reader, warns } = realReader();
    await store.scanRootFolder(root.id, { subtitleFromFolder: false });

    const summary = await reader.readRootFolder(root.id, root.path, SIGNAL);
    // The grouping seeded the book from the folder name, and the fold
    // says the same: the tags name no language since "und" stopped being
    // written as one (#405 review), so the first read writes nothing over
    // the seed — and the run reports the file it could not probe.
    expect(summary).toMatchObject({ books: 1, booksUpdated: 0, filesProbed: 2, filesFailed: 1 });
    expect(warns).toContainEqual(expect.objectContaining({ code: 'not_recognized' }));

    const book = await bookOf(goodFile);
    // The readable file still carries the book; the damaged one leaves
    // the book's length unestablished (#405).
    expect(book.title).toBe('Half Damaged');
    expect(book.durationMs).toBeNull();
    expect(book.missingSince).toBeNull();
  });

  it('cleans the odd sidecars instead of ending the run (#405 review)', async () => {
    const root = await makeRoot('odd-sidecars');
    const libraryFileId = await plantAudio(root, 'Odd Book/01 - One.m4a', [
      '-f', 'lavfi', '-i', 'sine=d=2',
      '-movflags', 'use_metadata_tags',
      '-metadata', 'album=Odd Book',
      '-c:a', 'aac',
    ]);
    // A second file: a book of one file carries no chapter rows, and the
    // refused sidecar chapter is proven against the chapters the files
    // do carry (#405).
    await plantAudio(root, 'Odd Book/02 - Two.m4a', [
      '-f', 'lavfi', '-i', 'sine=d=3',
      '-movflags', 'use_metadata_tags',
      '-metadata', 'album=Odd Book',
      '-c:a', 'aac',
    ]);
    // A desc.txt in UTF-16, its byte order mark and all: the read step
    // used to hand the parsers damage and the store a byte sequence it
    // rejects (Postgres 22021), and the book ended the run.
    const desc = join(root.path, 'Odd Book/desc.txt');
    await mkdir(dirname(desc), { recursive: true });
    await writeFile(desc, Buffer.from('\uFEFFA UTF-16 description', 'utf16le'));
    await record(root, 'Odd Book/desc.txt');
    // A metadata.json whose title carries a NUL, and whose chapter time
    // runs past what the columns hold (Postgres 22003).
    await plantFile(
      root,
      'Odd Book/metadata.json',
      JSON.stringify({ title: 'Odd\u0000 Title', chapters: [{ start: 0, end: 99_999_999, title: 'Far' }] }),
    );
    // An NFO whose copyright year is 0000, a year no date column keeps
    // (Postgres 22008).
    await plantFile(root, 'Odd Book/book.nfo', 'Title: Odd NFO\nCopyright: 0000\n');
    const { store, reader, warns } = realReader();
    await store.scanRootFolder(root.id, { subtitleFromFolder: false });

    const summary = await reader.readRootFolder(root.id, root.path, SIGNAL);
    expect(summary).toMatchObject({ books: 1, booksUpdated: 1, filesProbed: 2, filesFailed: 0 });
    // Nothing needed reporting: the values are cleaned, not caught, and
    // the run ends with the book fully read.
    expect(warns).toEqual([]);

    const book = await bookOf(libraryFileId);
    // The cleaned values land: the title without its NUL — the sidecar is
    // the last source, so it wins over the NFO's — the description
    // decoded from UTF-16, and no date from the year 0000.
    expect(book.title).toBe('Odd Title');
    expect(book.description).toBe('A UTF-16 description');
    expect(book.publishDate).toBeNull();
    expect(book.publishPrecision).toBeNull();
    // The sidecar's chapter of 99,999,999 seconds is refused: the book
    // keeps the chapters its files carry, one per file (#405).
    const chapters = await chaptersOf(book.id);
    expect(chapters).toHaveLength(2);
    expect(chapters.map(({ title, source }) => ({ title, source }))).toEqual([
      { title: '01 - One', source: 'file' },
      { title: '02 - Two', source: 'file' },
    ]);
  });

  it('keeps a locked field whatever the fold says', async () => {
    const root = await makeRoot('locked-book');
    const libraryFileId = await plantAudio(root, 'Locked Book/01 - One.m4a', [
      '-f', 'lavfi', '-i', 'sine=d=2',
      '-movflags', 'use_metadata_tags',
      '-metadata', 'album=Tag Title',
      '-c:a', 'aac',
    ]);
    const { store, reader } = realReader();
    await store.scanRootFolder(root.id, { subtitleFromFolder: false });
    const book = await bookOf(libraryFileId);
    expect(book.title).toBe('Locked Book');
    // A person locked the title: the album tag cannot take it over (#405).
    await database.db.update(audiobooks).set({ lockedFields: ['title'] }).where(eq(audiobooks.id, book.id));

    await reader.readRootFolder(root.id, root.path, SIGNAL);
    const after = await bookOf(libraryFileId);
    expect(after.title).toBe('Locked Book');
  });

  it('reads nothing from an empty library', async () => {
    const root = await makeRoot('empty-library');
    await plantFile(root, 'Only Sidecars/metadata.json', '{}');
    await plantFile(root, 'Only Sidecars/cover.png', 'not really a png');
    const { store, reader } = realReader();

    // A folder with no audio groups into no book (#404), and the read
    // step has nothing to read. The sidecars and the cover are present
    // files, but of no book (#404).
    const scan = await store.scanRootFolder(root.id, { subtitleFromFolder: false });
    expect(scan).toMatchObject({ files: 2, books: 0, booksAdded: 0 });
    const summary = await reader.readRootFolder(root.id, root.path, SIGNAL);
    expect(summary).toMatchObject({ books: 0, booksUpdated: 0, filesProbed: 0, filesCached: 0, filesFailed: 0 });
  });
});