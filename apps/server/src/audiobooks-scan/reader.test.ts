/**
 * The read step of #405 over stubbed stores: the fold's order comes from
 * the precedence setting, a file is probed once and then cached, a file
 * that cannot be read says nothing without stopping the book, and a
 * folder that stops answering ends the run. The real files and the real
 * database run the same step in read-real.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AUDIOBOOK_METADATA_PRECEDENCE,
  DEFAULT_AUDIOBOOK_SETTINGS,
  type AudiobookMetadataSource,
  type AudiobookSettings,
} from '@mediarr/shared';
import type { FileDetails } from '../library-details/details.js';
import { MAX_DURATION_MS, type ProbeResult } from '../library-details/ffprobe.js';
import type { FileToRead } from '../library-details/store.js';
import type { MediaFileAccess } from '../media-files/access.js';
import { MediaFileError } from '../media-files/access.js';
import { ToolMissingError } from '../media-files/run-tool.js';
import { createAudiobookReader, MAX_SIDECAR_BYTES } from './reader.js';
import type { AudiobookBookForReading, AudiobookMetadataUpdate } from './store.js';

const ROOT = '/root';
const SIGNAL = new AbortController().signal;

function details(overrides: Partial<FileDetails> = {}): FileDetails {
  return {
    container: 'mp4',
    durationMs: 60_000,
    bitRate: null,
    video: null,
    audio: [],
    subtitles: [],
    tags: null,
    chapters: null,
    overdriveMarkers: null,
    ...overrides,
  };
}

/** Audio tags in the shape the file reader hands the read step. */
const TAGS: NonNullable<FileDetails['tags']> = {
  title: null,
  artist: null,
  album: null,
  albumArtist: null,
  genre: null,
  date: null,
  originalDate: null,
  track: null,
  trackTotal: null,
  disc: null,
  discTotal: null,
  compilation: false,
  hasPicture: false,
  subtitle: null,
  composer: null,
  publisher: null,
  description: null,
  language: null,
  isbn: null,
  asin: null,
  series: null,
  seriesPart: null,
  grouping: null,
  musicBrainz: { recording: null, releaseTrack: null, release: null, releaseGroup: null, artists: [], albumArtists: [] },
};

interface HarnessOptions {
  /** The books the store loads for the read step. */
  books: AudiobookBookForReading[];
  settings?: Partial<AudiobookSettings>;
  /** What reading an unread file answers, by the library file's id. */
  probed?: Map<string, ProbeResult | Error>;
  /** What opening a sidecar answers, by the stored absolute path. */
  open?: Map<string, { size?: number; content: string | Buffer } | MediaFileError>;
  /** Details already stored for a file, by its id; they stand in for probing. */
  stored?: Map<string, ProbeResult>;
  /** Books whose apply throws, by book id — the store refusing a row (#405 review). */
  failBooks?: Map<string, Error>;
  /** Sidecars' contents, by the path relative to the root folder. */
  sidecars?: Map<string, string>;
}

interface Harness {
  reader: ReturnType<typeof createAudiobookReader>;
  applied: AudiobookMetadataUpdate[];
  probes: string[];
  warns: object[];
  settings: AudiobookSettings;
}

function harness(options: HarnessOptions): Harness {
  const applied: AudiobookMetadataUpdate[] = [];
  const probes: string[] = [];
  const warns: object[] = [];
  const settings: AudiobookSettings = {
    ...DEFAULT_AUDIOBOOK_SETTINGS,
    ...options.settings,
  };
  const sidecars = options.sidecars ?? new Map<string, string>();
  const stored = options.stored ?? new Map<string, ProbeResult>();
  const filesOf = new Map(options.books.flatMap(({ files }) => files.map(({ libraryFileId, path }) => [libraryFileId, path] as const)));
  const reader = createAudiobookReader({
    store: {
      loadBooksForReading: async () => options.books,
      applyBookMetadata: async (update) => {
        const failure = options.failBooks?.get(update.bookId);
        if (failure !== undefined) throw failure;
        applied.push(update);
        return { updated: true, chaptersRewritten: true, linksRewritten: true, filesUpdated: true };
      },
    },
    details: {
      files: async (ids) => {
        const found = new Map<string, { file: FileToRead; stored: ProbeResult | null }>();
        for (const id of ids) {
          const path = filesOf.get(id);
          if (path === undefined) continue;
          found.set(id, {
            file: {
              id,
              rootPath: ROOT,
              path,
              size: 1000,
              modifiedAt: new Date(1_700_000_000_000),
              inode: '1',
              device: '1',
            },
            stored: stored.get(id) ?? null,
          });
        }
        return found;
      },
    },
    reader: {
      read: async (file) => {
        probes.push(file.id);
        const answer = options.probed?.get(file.id);
        if (answer instanceof Error) throw answer;
        return answer ?? { details: details() };
      },
    },
    access: {
      open: async (storedPath: string) => {
        const answer = options.open?.get(storedPath);
        if (answer instanceof MediaFileError) throw answer;
        const content = answer?.content ?? sidecars.get(storedPath.slice(ROOT.length + 1)) ?? '';
        // A sidecar may carry bytes no UTF-8 string can: a UTF-16 file
        // with its byte order mark, a NUL in the middle of the text.
        const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
        return {
          size: answer?.size ?? bytes.length,
          read: async (buffer: Buffer) => bytes.copy(buffer, 0, 0, Math.min(bytes.length, buffer.length)),
          close: async () => undefined,
        };
      },
    } as unknown as MediaFileAccess,
    settings: { get: async () => settings },
    logger: { warn: (object: object) => void warns.push(object) },
  });
  return { reader, applied, probes, warns, settings };
}

/** One book's fixture: the files the read step works on, with what they answer. */
function book(options: {
  audio?: Array<{ name: string; details?: FileDetails }>;
  sidecars?: Record<string, string>;
  /** The book's locks (#408): a corrected play order reads as the order. */
  lockedFields?: string[];
} = {}): { book: AudiobookBookForReading; stored: Map<string, ProbeResult>; sidecars: Map<string, string> } {
  const files: AudiobookBookForReading['files'] = [];
  const stored = new Map<string, ProbeResult>();
  // The read step looks sidecars up by their path relative to the root
  // folder, so the fixture keys them the same way.
  const sidecars = new Map<string, string>(
    Object.entries(options.sidecars ?? {}).map(([name, content]) => [`Book/${name}`, content] as const),
  );
  (options.audio ?? []).forEach(({ name, details: fileDetails }, index) => {
    const id = `lf${index}`;
    files.push({
      id: `af${index}`,
      libraryFileId: id,
      path: `Book/${name}`,
      role: 'audio',
      discNumber: null,
      trackNumber: index + 1,
      playOrder: index + 1,
      missingSince: null,
      goneAt: null,
      firstSeenAt: new Date(0),
    });
    if (fileDetails !== undefined) stored.set(id, { details: fileDetails });
  });
  let meta = 0;
  for (const path of sidecars.keys()) {
    files.push({
      id: `afm${meta}`,
      libraryFileId: `lfm${meta}`,
      path,
      role: 'metadata',
      discNumber: null,
      trackNumber: null,
      playOrder: null,
      missingSince: null,
      goneAt: null,
      firstSeenAt: new Date(0),
    });
    meta += 1;
  }
  return {
    book: {
      bookId: 'book-1',
      path: `${ROOT}/Book`,
      lockedFields: options.lockedFields ?? [],
      files,
    },
    stored,
    sidecars,
  };
}

function run(fixture: ReturnType<typeof book>, options: Omit<HarnessOptions, 'books' | 'stored' | 'sidecars'> = {}) {
  return harness({
    books: [fixture.book],
    stored: fixture.stored,
    sidecars: fixture.sidecars,
    ...options,
  });
}

describe('the audiobook read step (#405)', () => {
  it('keeps the place of a file that only this scan missed, without probing it (#418)', async () => {
    const files = ['01 - One.mp3', '02 - Two.mp3', '03 - Three.mp3'];
    const fixture = book({
      audio: files.map((name) => ({ name, details: details({ durationMs: 1000 }) })),
    });
    fixture.book.files[1]!.missingSince = new Date(1);
    const { reader, applied, probes } = run(fixture);
    await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(applied[0]?.durationMs).toBe(3000);
    expect(applied[0]?.chapters?.chapters.map(({ startMs }) => startMs)).toEqual([0, 1000, 2000]);

    // Nothing is known about it, and there is nothing to read.
    fixture.stored.delete('lf1');
    await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(applied[1]?.durationMs).toBeNull();
    expect(probes).toEqual([]);

    // A second scan missed it too.
    fixture.book.files[1]!.goneAt = new Date(2);
    await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(applied[2]?.durationMs).toBe(2000);
  });

  it('folds the sources in the precedence order and applies what changed', async () => {
    const { reader, applied } = run(
      book({
        audio: [{ name: '01 - One.mp3', details: details({ tags: { ...TAGS, album: 'Tag Title' } }) }],
        sidecars: { 'metadata.json': JSON.stringify({ title: 'Sidecar Title' }) },
      }),
    );
    const summary = await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(summary).toMatchObject({ books: 1, booksUpdated: 1, filesProbed: 0, filesCached: 1 });
    // The default order ends with metadata.json: the person's edit wins.
    expect(applied[0]?.metadata.title).toBe('Sidecar Title');
  });

  it('lets reordering the setting change which value wins', async () => {
    const first = run(
      book({
        audio: [{ name: '01 - One.mp3', details: details({ tags: { ...TAGS, album: 'Tag Title' } }) }],
        sidecars: { 'metadata.json': JSON.stringify({ title: 'Sidecar Title' }) },
      }),
    );
    await first.reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(first.applied[0]?.metadata.title).toBe('Sidecar Title');

    // The audio tags last: their album tag wins over the sidecar.
    const second = run(
      book({
        audio: [{ name: '01 - One.mp3', details: details({ tags: { ...TAGS, album: 'Tag Title' } }) }],
        sidecars: { 'metadata.json': JSON.stringify({ title: 'Sidecar Title' }) },
      }),
      {
        settings: {
          metadataPrecedence: [
            ...DEFAULT_AUDIOBOOK_METADATA_PRECEDENCE.filter(
              (source) => source !== 'audio_tags' && source !== 'metadata_json',
            ),
            'metadata_json',
            'audio_tags',
          ] satisfies AudiobookMetadataSource[],
        },
      },
    );
    await second.reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(second.applied[0]?.metadata.title).toBe('Tag Title');
  });

  it('lets the chapters ride the same fold', async () => {
    const embedded = [
      { startMs: 0, endMs: 30_000, title: 'Embedded One' },
      { startMs: 30_000, endMs: 60_000, title: 'Embedded Two' },
    ];
    const make = () =>
      book({
        audio: [{ name: '01 - One.mp3', details: details({ chapters: embedded, durationMs: 60_000 }) }],
        sidecars: {
          'metadata.json': JSON.stringify({ title: 'T', chapters: [{ start: 0, end: 60, title: 'Edited' }] }),
        },
      });
    const first = run(make());
    await first.reader.readRootFolder('root-1', ROOT, SIGNAL);
    // The default order: the sidecar's chapters are the last source's.
    expect(first.applied[0]?.chapters).toMatchObject({
      source: 'metadata_json',
      chapters: [{ startMs: 0, endMs: 60_000, title: 'Edited' }],
    });

    const second = run(make(), {
      settings: {
        metadataPrecedence: [
          'metadata_json',
          ...DEFAULT_AUDIOBOOK_METADATA_PRECEDENCE.filter((source) => source !== 'metadata_json'),
        ],
      },
    });
    await second.reader.readRootFolder('root-1', ROOT, SIGNAL);
    // Reordered: the audio files' own chapters win.
    expect(second.applied[0]?.chapters).toMatchObject({ source: 'embedded', chapters: embedded });
  });

  it('does not probe a file whose stored details are still current', async () => {
    const { reader, applied, probes } = run(
      book({ audio: [{ name: '01 - One.mp3', details: details({ tags: { ...TAGS, album: 'Cached' } }) }] }),
    );
    const summary = await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(probes).toEqual([]);
    expect(summary).toMatchObject({ filesCached: 1, filesProbed: 0 });
    expect(applied[0]?.metadata.title).toBe('Cached');
  });

  it('reports a file that cannot be probed and goes on with the book', async () => {
    // The first file is unreadable; the second's length stands, and the
    // damaged one leaves the book's length unestablished.
    const { reader, applied, probes, warns } = run(
      book({
        audio: [{ name: '01 - One.mp3' }, { name: '02 - Two.mp3', details: details({ durationMs: 60_000 }) }],
      }),
      { probed: new Map([['lf0', { error: 'not_recognized' as const }]]) },
    );
    const summary = await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(probes).toEqual(['lf0']);
    expect(summary).toMatchObject({ filesFailed: 1, filesProbed: 1, filesCached: 1 });
    expect(warns).toContainEqual(expect.objectContaining({ code: 'not_recognized' }));
    expect(applied[0]?.durationMs).toBeNull();
  });

  it('reports a file access refuses with its static code', async () => {
    const { reader, warns } = run(book({ audio: [{ name: '01 - One.mp3' }] }), {
      probed: new Map([['lf0', new MediaFileError('file_not_readable')]]),
    });
    const summary = await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(summary).toMatchObject({ filesFailed: 1 });
    expect(warns).toContainEqual(expect.objectContaining({ code: 'file_not_readable' }));
  });

  it('ends the run when ffprobe is not installed, and keeps the grouping\'s writes', async () => {
    const { reader, applied, warns } = run(book({ audio: [{ name: '01 - One.mp3' }] }), {
      probed: new Map([['lf0', new ToolMissingError('ffprobe')]]),
    });
    const summary = await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(applied).toEqual([]);
    expect(summary).toMatchObject({ books: 0 });
    expect(warns).toContainEqual(expect.objectContaining({ code: 'tool_missing' }));
  });

  it('ends the run when a folder stops answering', async () => {
    // A sidecar whose folder stopped answering.
    const sidecarStop = run(
      book({
        audio: [{ name: '01 - One.mp3', details: details() }],
        sidecars: { 'metadata.json': '{}' },
      }),
      { open: new Map([[`${ROOT}/Book/metadata.json`, new MediaFileError('folder_unresponsive')]]) },
    );
    await expect(sidecarStop.reader.readRootFolder('root-1', ROOT, SIGNAL)).rejects.toMatchObject({
      code: 'folder_unresponsive',
    });

    // A file whose read says the folder is busy.
    const busy = run(book({ audio: [{ name: '01 - One.mp3' }] }), {
      probed: new Map([['lf0', new MediaFileError('folder_busy')]]),
    });
    await expect(busy.reader.readRootFolder('root-1', ROOT, SIGNAL)).rejects.toMatchObject({
      code: 'folder_busy',
    });
  });

  it('goes on with the next book when one book fails, and says so with its id (#405 review)', async () => {
    const twoBooks = () => {
      const first = book({ audio: [{ name: '01 - One.mp3', details: details() }] });
      const second = book({ audio: [{ name: '02 - Two.mp3', details: details() }] });
      second.book.bookId = 'book-2';
      return { first, second };
    };
    const generic = twoBooks();
    const plain = harness({
      books: [generic.first.book, generic.second.book],
      stored: new Map([...generic.first.stored, ...generic.second.stored]),
      sidecars: new Map([...generic.first.sidecars, ...generic.second.sidecars]),
      failBooks: new Map([['book-1', new Error('a damaged value reached the store')]]),
    });
    const summary = await plain.reader.readRootFolder('root-1', ROOT, SIGNAL);
    // One odd book ends nothing: the report is the book's id and a static
    // code, and the run goes on with the next book.
    expect(plain.warns).toContainEqual({ bookId: 'book-1', code: 'book_read_failed' });
    expect(plain.applied.map(({ bookId }) => bookId)).toEqual(['book-2']);
    expect(summary).toMatchObject({ books: 2, booksUpdated: 1 });

    // A failure that is a file error is reported with its static code.
    const media = twoBooks();
    const fileError = harness({
      books: [media.first.book, media.second.book],
      stored: new Map([...media.first.stored, ...media.second.stored]),
      sidecars: new Map([...media.first.sidecars, ...media.second.sidecars]),
      failBooks: new Map([['book-1', new MediaFileError('file_not_readable')]]),
    });
    await fileError.reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(fileError.warns).toContainEqual({ bookId: 'book-1', code: 'file_not_readable' });
    expect(fileError.applied.map(({ bookId }) => bookId)).toEqual(['book-2']);
  });

  it('leaves a sidecar that is too large unread, and says so', async () => {
    const { reader, applied, warns } = run(
      book({
        audio: [{ name: '01 - One.mp3', details: details() }],
        sidecars: { 'metadata.json': JSON.stringify({ title: 'Too big' }) },
      }),
      {
        open: new Map([
          [
            `${ROOT}/Book/metadata.json`,
            { size: MAX_SIDECAR_BYTES + 1, content: JSON.stringify({ title: 'Too big' }) },
          ],
        ]),
      },
    );
    await reader.readRootFolder('root-1', ROOT, SIGNAL);
    // The sidecar is no sidecar: the folder name stands in for the title.
    expect(applied[0]?.metadata.title).toBe('Book');
    expect(warns).toContainEqual(expect.objectContaining({ size: MAX_SIDECAR_BYTES + 1 }));
  });

  it('decodes a UTF-16 sidecar by its byte order mark, and drops zero characters (#405 review)', async () => {
    const fixture = book({
      audio: [{ name: '01 - One.mp3', details: details() }],
      sidecars: { 'desc.txt': 'the open map replaces this placeholder' },
    });
    const { reader, applied } = harness({
      books: [fixture.book],
      stored: fixture.stored,
      sidecars: fixture.sidecars,
      open: new Map([
        [
          // A UTF-16LE desc.txt, its byte order mark and a NUL and all: a
          // tool wrote it, and the parsers used to see damage and the
          // store a byte sequence it rejects.
          `${ROOT}/Book/desc.txt`,
          { content: Buffer.from('\uFEFFA UTF-16 tale\u0000', 'utf16le') },
        ],
      ]),
    });
    const summary = await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(summary).toMatchObject({ books: 1, booksUpdated: 1 });
    expect(applied[0]?.metadata.description).toBe('A UTF-16 tale');

    // A NUL in an ordinary UTF-8 sidecar comes off the same way.
    const nul = book({
      audio: [{ name: '01 - One.mp3', details: details() }],
      sidecars: { 'desc.txt': 'A\u0000B tale' },
    });
    const stripped = harness({ books: [nul.book], stored: nul.stored, sidecars: nul.sidecars });
    await stripped.reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(stripped.applied[0]?.metadata.description).toBe('AB tale');
  });

  it('decodes a UTF-8 sidecar whose byte order mark would lose it (#405 review)', async () => {
    // Tools write some sidecars with a UTF-8 byte order mark: it is no
    // text, and a metadata.json that carried one used to reach JSON.parse
    // as damage and lose the whole sidecar.
    const fixture = book({
      audio: [{ name: '01 - One.mp3', details: details() }],
      sidecars: { 'metadata.json': 'placeholder' },
    });
    const { reader, applied } = harness({
      books: [fixture.book],
      stored: fixture.stored,
      sidecars: fixture.sidecars,
      open: new Map([
        [
          `${ROOT}/Book/metadata.json`,
          { content: Buffer.from('\uFEFF{"title": "BOM Title"}', 'utf8') },
        ],
      ]),
    });
    await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(applied[0]?.metadata.title).toBe('BOM Title');
  });

  it('sums the files\' lengths, and leaves the book\'s unestablished when one is unknown', async () => {
    const whole = run(
      book({
        audio: [
          { name: '01 - One.mp3', details: details({ durationMs: 60_000 }) },
          { name: '02 - Two.mp3', details: details({ durationMs: 30_000 }) },
        ],
      }),
    );
    await whole.reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(whole.applied[0]?.durationMs).toBe(90_000);

    const half = run(
      book({
        audio: [{ name: '01 - One.mp3', details: details({ durationMs: 60_000 }) }, { name: '02 - Two.mp3' }],
      }),
      { probed: new Map([['lf1', { error: 'timed_out' as const }]]) },
    );
    await half.reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(half.applied[0]?.durationMs).toBeNull();

    // A book of files that each run near twenty-four days sums past what
    // the integer column holds: the sum keeps the cap, and the store
    // answers no 22003 (#405 review).
    const overflow = run(
      book({
        audio: [
          { name: '01 - One.mp3', details: details({ durationMs: MAX_DURATION_MS }) },
          { name: '02 - Two.mp3', details: details({ durationMs: MAX_DURATION_MS }) },
        ],
      }),
    );
    await overflow.reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(overflow.applied[0]?.durationMs).toBe(MAX_DURATION_MS);
  });

  it('takes the audio tags from the first file that could be read', async () => {
    // The first file could not be probed: it says nothing, and the second
    // file's tags carry the book.
    const { reader, applied } = run(
      book({
        audio: [
          { name: '01 - One.mp3' },
          { name: '02 - Two.mp3', details: details({ tags: { ...TAGS, album: 'The Book', composer: 'Andy Serkis' } }) },
        ],
      }),
      { probed: new Map([['lf0', { error: 'not_recognized' as const }]]) },
    );
    await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(applied[0]?.metadata.title).toBe('The Book');
    expect(applied[0]?.metadata.narrators).toEqual(['Andy Serkis']);
  });

  it('refines the play order from the tags\' disc and track numbers', async () => {
    // The tags name disc 2 track 1 and disc 1 track 9: the names' order was
    // 01 before 02, the tags' order puts them the other way round.
    const { reader, applied } = run(
      book({
        audio: [
          { name: '01 - One.mp3', details: details({ tags: { ...TAGS, disc: 2, track: 1 } }) },
          { name: '02 - Two.mp3', details: details({ tags: { ...TAGS, disc: 1, track: 9 } }) },
        ],
      }),
    );
    await reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(applied[0]?.files).toEqual([
      { libraryFileId: 'lf1', discNumber: 1, trackNumber: 9, playOrder: 1 },
      { libraryFileId: 'lf0', discNumber: 2, trackNumber: 1, playOrder: 2 },
    ]);
  });

  it('reads a hand-corrected play order as the order (#408 review)', async () => {
    // The stored order says "02 - Two" plays first; the tags' track
    // numbers say "01 - One" does (7 before 9). A corrected order is the
    // order (#408 review): the read step builds the book — and its
    // chapters — in the order that plays, and the tags refine disc and
    // track without reordering it. The fixture stores the files at the
    // play order it is given them in — "02 - Two" first, the
    // correction's order.
    const audio = () => [
      { name: '02 - Two.mp3', details: details({ tags: { ...TAGS, title: 'Two', track: 9 } }) },
      { name: '01 - One.mp3', details: details({ tags: { ...TAGS, title: 'One', track: 7 } }) },
    ];
    const locked = run(book({ audio: audio(), lockedFields: ['playOrder'] }));
    await locked.reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(locked.applied[0]?.files).toEqual([
      { libraryFileId: 'lf0', discNumber: null, trackNumber: 9, playOrder: 1 },
      { libraryFileId: 'lf1', discNumber: null, trackNumber: 7, playOrder: 2 },
    ]);
    // The chapters follow the corrected order: the file that plays first
    // opens the book, titled by its own tag the way per-file chapters are.
    expect(locked.applied[0]?.chapters).toMatchObject({
      source: 'file',
      chapters: [
        { startMs: 0, endMs: 60_000, title: 'Two' },
        { startMs: 60_000, endMs: 120_000, title: 'One' },
      ],
    });

    // The same book without the correction: the tags' numbers order it —
    // "01 - One" plays first, the way the read step always did.
    const unlocked = run(book({ audio: audio() }));
    await unlocked.reader.readRootFolder('root-1', ROOT, SIGNAL);
    expect(unlocked.applied[0]?.files).toEqual([
      { libraryFileId: 'lf1', discNumber: null, trackNumber: 7, playOrder: 1 },
      { libraryFileId: 'lf0', discNumber: null, trackNumber: 9, playOrder: 2 },
    ]);
    expect(unlocked.applied[0]?.chapters).toMatchObject({
      source: 'file',
      chapters: [
        { startMs: 0, endMs: 60_000, title: 'One' },
        { startMs: 60_000, endMs: 120_000, title: 'Two' },
      ],
    });
  });

  it('falls back to the numbers the file name carries, not the stored row (#405 review)', async () => {
    // The file was renamed since the last scan: its row still carries the
    // numbers the old name gave it, and the tags name none — the fallback
    // reads the path, so the new name's numbers land, not the stale ones
    // (#405 review).
    const { reader, applied } = run(
      book({ audio: [{ name: 'CD2/05 - Five.mp3', details: details() }] }),
    );
    await reader.readRootFolder('root-1', ROOT, SIGNAL);
    // The fixture's row carries trackNumber 1 and no disc — what an
    // earlier scan of the file's old name wrote.
    expect(applied[0]?.files).toEqual([
      { libraryFileId: 'lf0', discNumber: 2, trackNumber: 5, playOrder: 1 },
    ]);
  });

  it('applies the same values twice for an unchanged library', async () => {
    // The first run probes and applies; the details are then stored, and
    // the second run finds them and must apply the very same values — the
    // store then writes nothing, and the run writes nothing either (#404).
    const fixture = book({
      audio: [
        { name: '01 - One.mp3' },
        { name: '02 - Two.mp3' },
      ],
      sidecars: { 'metadata.json': JSON.stringify({ narrators: ['Andy Serkis'] }) },
    });
    const applied: AudiobookMetadataUpdate[] = [];
    const summaries: Array<{ filesProbed: number; filesCached: number }> = [];
    const reader = createAudiobookReader({
      store: {
        loadBooksForReading: async () => [fixture.book],
        applyBookMetadata: async (update) => {
          applied.push(update);
          return { updated: applied.length === 1, chaptersRewritten: true, linksRewritten: true, filesUpdated: true };
        },
      },
      details: {
        files: async (ids) => {
          const found = new Map<string, { file: FileToRead; stored: ProbeResult | null }>();
          for (const id of ids) {
            const file = fixture.book.files.find(({ libraryFileId }) => libraryFileId === id);
            if (file === undefined) continue;
            found.set(id, {
              file: {
                id,
                rootPath: ROOT,
                path: file.path,
                size: 1000,
                modifiedAt: new Date(1_700_000_000_000),
                inode: '1',
                device: '1',
              },
              // What the read stored stands in for the next run's cache.
              stored: fixture.stored.get(id) ?? null,
            });
          }
          return found;
        },
      },
      reader: {
        read: async (file) => {
          const answer: ProbeResult = { details: details({ tags: { ...TAGS, album: 'The Book' } }) };
          // The real reader stores what it found; the fixture emulates it.
          fixture.stored.set(file.id, answer);
          return answer;
        },
      },
      access: {
        open: async (storedPath: string) => {
          const content = fixture.sidecars.get(storedPath.slice(ROOT.length + 1)) ?? '';
          return {
            size: Buffer.byteLength(content),
            read: async (buffer: Buffer) => buffer.write(content, 0, 'utf8'),
            close: async () => undefined,
          };
        },
      } as unknown as MediaFileAccess,
      settings: {
        get: async () => ({ ...DEFAULT_AUDIOBOOK_SETTINGS }),
      },
      logger: { warn: () => undefined },
    });
    summaries.push(await reader.readRootFolder('root-1', ROOT, SIGNAL));
    summaries.push(await reader.readRootFolder('root-1', ROOT, SIGNAL));
    expect(applied).toHaveLength(2);
    expect(applied[1]).toEqual(applied[0]);
    expect(summaries[0]).toMatchObject({ filesProbed: 2 });
    expect(summaries[1]).toMatchObject({ filesProbed: 0, filesCached: 2 });
  });
});