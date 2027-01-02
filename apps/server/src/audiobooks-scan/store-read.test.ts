/**
 * The read step's store writes of #405 run in SQL, so this needs
 * Postgres, as in CI: what the load hands the read step, and what the
 * apply writes — the fields, the credits, the chapters and the files'
 * refined order, each only when it changed, never over a locked field,
 * and nothing at all on a second run of an unchanged library (#404's
 * rule). The fold itself is covered unit-for-unit in the module's
 * reading tests; this file exercises the SQL and the idempotence.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asc, eq } from 'drizzle-orm';
import { DEFAULT_AUDIOBOOK_SETTINGS, type AudiobookMetadataSource } from '@mediarr/shared';
import { emptyAudiobookMetadata } from '@mediarr/module-audiobooks';
import { schema } from '@mediarr/db';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createAudiobookScanStore, type AudiobookMetadataUpdate } from './store.js';
import { AUDIOBOOK_SETTING_KEYS, createAudiobookSettingsStore } from './settings.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const OFF = { subtitleFromFolder: false };

describe.skipIf(databaseUrl === undefined)('the read step\'s store (#405)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
  }, 60_000);
  afterAll(() => database?.close());

  const {
    audiobooks,
    audiobookAuthors,
    audiobookNarrators,
    audiobookBookAuthors,
    audiobookBookNarrators,
    audiobookBookSeries,
    audiobookChapters,
    audiobookFiles,
    libraryFiles,
    rootFolders,
  } = schema;

  /** Each test gets a root folder of its own: the store works within one. */
  async function root(path: string) {
    const [row] = await database.db
      .insert(rootFolders)
      .values({ moduleId: 'audiobooks', path })
      .returning();
    return row!;
  }

  async function file(rootFolderId: string, path: string) {
    const [row] = await database.db
      .insert(libraryFiles)
      .values({
        rootFolderId,
        module: 'audiobooks',
        path,
        size: 5_000_000,
        modifiedAt: new Date(1_700_000_000_000),
        inode: randomUUID(),
        device: '1',
      })
      .returning();
    return row!;
  }

  /** One scanned book of a root folder, with its file rows. */
  async function scannedBook(rootFolderId: string, path: string) {
    const store = createAudiobookScanStore(database.db);
    const summary = await store.scanRootFolder(rootFolderId, OFF);
    expect(summary.books).toBe(1);
    const [book] = await database.db
      .select()
      .from(audiobooks)
      .where(eq(audiobooks.path, path));
    expect(book).toBeDefined();
    const files = await database.db
      .select()
      .from(audiobookFiles)
      .where(eq(audiobookFiles.bookId, book!.id));
    return { store, book: book!, files };
  }

  function update(bookId: string, overrides: Partial<Omit<AudiobookMetadataUpdate, 'bookId'>> = {}): AudiobookMetadataUpdate {
    return {
      bookId,
      metadata: emptyAudiobookMetadata(),
      chapters: null,
      durationMs: null,
      files: [],
      ...overrides,
    };
  }

  async function bookRow(bookId: string) {
    const [row] = await database.db.select().from(audiobooks).where(eq(audiobooks.id, bookId));
    return row!;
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
      .orderBy(asc(audiobookChapters.chapterOrder));
  }

  async function creditsOf(bookId: string) {
    const [authors, narrators] = await Promise.all([
      database.db
        .select({ name: audiobookAuthors.name, position: audiobookBookAuthors.position })
        .from(audiobookBookAuthors)
        .innerJoin(audiobookAuthors, eq(audiobookBookAuthors.authorId, audiobookAuthors.id))
        .where(eq(audiobookBookAuthors.bookId, bookId))
        .orderBy(asc(audiobookBookAuthors.position)),
      database.db
        .select({ name: audiobookNarrators.name, position: audiobookBookNarrators.position })
        .from(audiobookBookNarrators)
        .innerJoin(audiobookNarrators, eq(audiobookBookNarrators.narratorId, audiobookNarrators.id))
        .where(eq(audiobookBookNarrators.bookId, bookId))
        .orderBy(asc(audiobookBookNarrators.position)),
    ]);
    return { authors, narrators };
  }

  describe('the load', () => {
    it('loads the books with present audio, oldest first, files by path', async () => {
      const { db } = database;
      const folder = await root('/media/read-order');
      await file(folder.id, 'Author A/Book One/01 - One.mp3');
      await file(folder.id, 'Author A/Book One/cover.png');
      await file(folder.id, 'Author A/Book One/metadata.json');
      await file(folder.id, 'Author B/Book Two/01 - One.mp3');
      const store = createAudiobookScanStore(db);
      await store.scanRootFolder(folder.id, OFF);

      // The load's order is the tie-break every read runs on: make Book
      // Two the newer book, so Book One must come first whatever order
      // the rows come back in.
      await db
        .update(audiobooks)
        .set({ createdAt: new Date(Date.now() + 60_000) })
        .where(eq(audiobooks.title, 'Book Two'));

      const loaded = await store.loadBooksForReading(folder.id);
      expect(loaded.map(({ path: bookPath }) => bookPath)).toEqual([
        '/media/read-order/Author A/Book One',
        '/media/read-order/Author B/Book Two',
      ]);
      // Every file of the book rides along, sidecars included, by path.
      expect(loaded[0]!.files.map(({ path }) => path)).toEqual([
        'Author A/Book One/01 - One.mp3',
        'Author A/Book One/cover.png',
        'Author A/Book One/metadata.json',
      ]);
      expect(loaded[0]!.files[0]).toMatchObject({ role: 'audio', playOrder: 1, missingSince: null });
    });

    it('leaves out a book whose audio is all gone, and nothing for an empty folder', async () => {
      const { db } = database;
      const folder = await root('/media/read-gone');
      const a = await file(folder.id, 'Book A/01 - One.mp3');
      await file(folder.id, 'Book B/01 - One.mp3');
      const store = createAudiobookScanStore(db);
      await store.scanRootFolder(folder.id, OFF);

      // Book B's audio goes missing: the grouping flags it (#404) and the
      // read step has nothing to read.
      await db.update(libraryFiles).set({ missingSince: new Date() }).where(eq(libraryFiles.id, a.id));
      const loaded = await store.loadBooksForReading(folder.id);
      expect(loaded.map(({ path }) => path)).toEqual(['/media/read-gone/Book B']);

      // A root folder without books answers nothing.
      const empty = await root('/media/read-empty');
      expect(await store.loadBooksForReading(empty.id)).toEqual([]);
    });
  });

  describe('the apply', () => {
    it('writes what the fold carries and keeps what it does not', async () => {
      const folder = await root('/media/apply');
      await file(folder.id, 'Author/Book [B08N5WRWNW]/01 - One.mp3');
      const { store, book } = await scannedBook(folder.id, '/media/apply/Author/Book [B08N5WRWNW]');

      const metadata = emptyAudiobookMetadata();
      metadata.title = 'Read Title';
      metadata.description = 'A description from the files.';
      metadata.narrators = ['Narrator One'];
      const result = await store.applyBookMetadata(
        update(book.id, { metadata, durationMs: 60_000 }),
      );
      expect(result).toMatchObject({ updated: true, linksRewritten: true });

      const after = await bookRow(book.id);
      expect(after.title).toBe('Read Title');
      expect(after.description).toBe('A description from the files.');
      expect(after.durationMs).toBe(60_000);
      // The fold said nothing about the ASIN: the scan's value stands (#405).
      expect(after.asin).toBe('B08N5WRWNW');
      expect(await creditsOf(book.id)).toMatchObject({
        narrators: [{ name: 'Narrator One', position: 1 }],
      });
    });

    it('sanitizes the description the fold carries (#408)', async () => {
      const folder = await root('/media/read-desc');
      await file(folder.id, 'Author/Book/01 - One.mp3');
      const { store, book } = await scannedBook(folder.id, '/media/read-desc/Author/Book');

      // A sidecar or a provider carries HTML: the write strips the script,
      // the markup and the comment, and every reader gets safe text.
      const dirty = emptyAudiobookMetadata();
      dirty.description = '<p>A <script>alert(1)</script><b>bold</b> claim<!-- note --></p>';
      expect((await store.applyBookMetadata(update(book.id, { metadata: dirty }))).updated).toBe(true);
      expect((await bookRow(book.id)).description).toBe('A bold claim');

      // The same HTML again: the sanitized form is the fixed point, so
      // the second run writes nothing (#408's idempotence).
      expect((await store.applyBookMetadata(update(book.id, { metadata: dirty }))).updated).toBe(false);

      // A description that cleans to nothing stores as null, the way the
      // other fields hold their empty (#408 review): the fold carries
      // `<p></p>`, and the column holds null for it — not an empty text.
      const nothing = emptyAudiobookMetadata();
      nothing.description = '<p></p>';
      expect((await store.applyBookMetadata(update(book.id, { metadata: nothing }))).updated).toBe(true);
      expect((await bookRow(book.id)).description).toBeNull();
      // The same again: null is the fixed point, so the run writes nothing.
      expect((await store.applyBookMetadata(update(book.id, { metadata: nothing }))).updated).toBe(false);

      // A row written before #408 holds its markup until the next read
      // finds it clean and rewrites it.
      await database.db
        .update(audiobooks)
        .set({ description: '<b>kept</b> markup' })
        .where(eq(audiobooks.id, book.id));
      const clean = emptyAudiobookMetadata();
      clean.description = 'kept markup';
      expect((await store.applyBookMetadata(update(book.id, { metadata: clean }))).updated).toBe(true);
      expect((await bookRow(book.id)).description).toBe('kept markup');
    });

    it('keeps the locked fields whatever the fold says — every one of them (#405 review)', async () => {
      const folder = await root('/media/locked');
      // No author folder above the book: the scan writes no credits, so
      // the locked fields below are the only thing that could change.
      await file(folder.id, 'Book/01 - One.mp3');
      const { store, book } = await scannedBook(folder.id, '/media/locked/Book');
      // Every field a person can lock, locked at once: the fold carries a
      // different value for each, and none of them may land. The locks
      // were ignored for half of these once (#405 review), so the test
      // goes through all of them — it would catch the next one.
      await database.db
        .update(audiobooks)
        .set({
          lockedFields: [
            'title',
            'subtitle',
            'description',
            'publisher',
            'publishDate',
            'publishPrecision',
            'language',
            'asin',
            'isbn',
            'explicit',
            'abridged',
            'genres',
            'tags',
            'authors',
            'narrators',
            'series',
            'chapters',
          ],
        })
        .where(eq(audiobooks.id, book.id));

      const metadata = emptyAudiobookMetadata();
      metadata.title = 'Fold Title';
      metadata.subtitle = 'Fold Subtitle';
      metadata.description = 'Fold Description';
      metadata.publisher = 'Fold Publisher';
      metadata.publishDate = '2020-01-01';
      metadata.publishPrecision = 'year';
      metadata.language = 'fold';
      metadata.asin = 'B000FOLDED';
      metadata.isbn = '9780000000001';
      metadata.explicit = true;
      metadata.abridged = true;
      metadata.genres = ['Fold Genre'];
      metadata.tags = ['Fold Tag'];
      metadata.authors = ['Fold Author'];
      metadata.narrators = ['Fold Narrator'];
      metadata.series = { name: 'Fold Series', sequence: null };
      const chapters = {
        chapters: [{ startMs: 0, endMs: 30_000, title: 'Fold Chapter' }],
        source: 'embedded' as const,
      };
      const result = await store.applyBookMetadata(update(book.id, { metadata, chapters }));
      expect(result).toEqual({ updated: false, chaptersRewritten: false, linksRewritten: false, filesUpdated: false });

      const after = await bookRow(book.id);
      expect(after.title).toBe('Book');
      expect(after.subtitle).toBeNull();
      expect(after.description).toBeNull();
      expect(after.publisher).toBeNull();
      expect(after.publishDate).toBeNull();
      expect(after.publishPrecision).toBeNull();
      expect(after.language).toBeNull();
      expect(after.asin).toBeNull();
      expect(after.isbn).toBeNull();
      expect(after.explicit).toBe(false);
      expect(after.abridged).toBe(false);
      expect(after.genres).toEqual([]);
      expect(after.tags).toEqual([]);
      const credits = await creditsOf(book.id);
      expect(credits.authors).toEqual([]);
      expect(credits.narrators).toEqual([]);
      const [series] = await database.db
        .select()
        .from(audiobookBookSeries)
        .where(eq(audiobookBookSeries.bookId, book.id));
      expect(series).toBeUndefined();
      // The locked chapters keep what is stored — here, none.
      expect(await chaptersOf(book.id)).toEqual([]);
    });

    it('rewrites the credits only when they changed, in the fold\'s order', async () => {
      const folder = await root('/media/credit-order');
      await file(folder.id, 'Book/01 - One.mp3');
      const { store, book } = await scannedBook(folder.id, '/media/credit-order/Book');

      const first = emptyAudiobookMetadata();
      first.authors = ['Terry Pratchett', 'Neil Gaiman'];
      expect((await store.applyBookMetadata(update(book.id, { metadata: first }))).linksRewritten).toBe(true);
      expect((await creditsOf(book.id)).authors).toEqual([
        { name: 'Terry Pratchett', position: 1 },
        { name: 'Neil Gaiman', position: 2 },
      ]);

      // The same credits again: the links are not rewritten (#404's rule).
      expect((await store.applyBookMetadata(update(book.id, { metadata: first }))).linksRewritten).toBe(false);

      // The order changes: the links are rewritten the other way round.
      const swapped = emptyAudiobookMetadata();
      swapped.authors = ['Neil Gaiman', 'Terry Pratchett'];
      expect((await store.applyBookMetadata(update(book.id, { metadata: swapped }))).linksRewritten).toBe(true);
      expect((await creditsOf(book.id)).authors).toEqual([
        { name: 'Neil Gaiman', position: 1 },
        { name: 'Terry Pratchett', position: 2 },
      ]);
    });

    it('stores the chapters with their source, and a missing end at its start', async () => {
      const folder = await root('/media/chapters');
      await file(folder.id, 'Book/01 - One.mp3');
      const { store, book } = await scannedBook(folder.id, '/media/chapters/Book');

      const chapters = {
        chapters: [
          { startMs: 0, endMs: 30_000, title: 'One' },
          { startMs: 30_000, endMs: null, title: null },
        ],
        source: 'embedded' as const,
      };
      expect((await store.applyBookMetadata(update(book.id, { chapters }))).chaptersRewritten).toBe(true);
      expect(await chaptersOf(book.id)).toEqual([
        { chapterOrder: 1, startMs: 0, endMs: 30_000, title: 'One', source: 'embedded' },
        // The damaged set's missing end ends where it starts (#405).
        { chapterOrder: 2, startMs: 30_000, endMs: 30_000, title: null, source: 'embedded' },
      ]);

      // The same chapters again: nothing is rewritten.
      expect((await store.applyBookMetadata(update(book.id, { chapters }))).chaptersRewritten).toBe(false);

      // The same chapters from another source: they are rewritten, for the
      // source is part of what is stored (#405).
      expect(
        (await store.applyBookMetadata(update(book.id, { chapters: { ...chapters, source: 'metadata_json' } })))
          .chaptersRewritten,
      ).toBe(true);
      expect((await chaptersOf(book.id))[0]!.source).toBe('metadata_json');

      // No chapters: what is stored stands.
      expect((await store.applyBookMetadata(update(book.id, { chapters: null }))).chaptersRewritten).toBe(false);
      expect(await chaptersOf(book.id)).toHaveLength(2);
    });

    it('refines the files\' disc, track and play order, only on a change', async () => {
      const folder = await root('/media/file-order');
      const one = await file(folder.id, 'Book/01 - One.mp3');
      const two = await file(folder.id, 'Book/02 - Two.mp3');
      const { store, book } = await scannedBook(folder.id, '/media/file-order/Book');

      const refined = {
        files: [
          { libraryFileId: two.id, discNumber: 1, trackNumber: 9, playOrder: 1 },
          { libraryFileId: one.id, discNumber: 2, trackNumber: 1, playOrder: 2 },
        ],
      };
      expect((await store.applyBookMetadata(update(book.id, refined))).filesUpdated).toBe(true);
      const after = await database.db
        .select()
        .from(audiobookFiles)
        .where(eq(audiobookFiles.bookId, book.id))
        .orderBy(asc(audiobookFiles.playOrder));
      expect(after.map(({ libraryFileId, discNumber, trackNumber, playOrder }) => ({ libraryFileId, discNumber, trackNumber, playOrder }))).toEqual([
        { libraryFileId: two.id, discNumber: 1, trackNumber: 9, playOrder: 1 },
        { libraryFileId: one.id, discNumber: 2, trackNumber: 1, playOrder: 2 },
      ]);

      expect((await store.applyBookMetadata(update(book.id, refined))).filesUpdated).toBe(false);
    });

    it('keeps a corrected play order whatever the tags refine (#408)', async () => {
      const folder = await root('/media/locked-order');
      const one = await file(folder.id, 'Book/01 - One.mp3');
      const two = await file(folder.id, 'Book/02 - Two.mp3');
      const { store, book } = await scannedBook(folder.id, '/media/locked-order/Book');

      // A person corrected the order by hand and locked it (#408): the
      // scan filled 1 and 2, the hand swapped them.
      await database.db
        .update(audiobooks)
        .set({ lockedFields: ['playOrder'] })
        .where(eq(audiobooks.id, book.id));
      await database.db
        .update(audiobookFiles)
        .set({ playOrder: 2 })
        .where(eq(audiobookFiles.libraryFileId, one.id));
      await database.db
        .update(audiobookFiles)
        .set({ playOrder: 1 })
        .where(eq(audiobookFiles.libraryFileId, two.id));

      // The read step refines disc and track from the tags' numbers, but
      // the corrected order stays whatever the tags say.
      const refined = {
        files: [
          { libraryFileId: one.id, discNumber: 1, trackNumber: 5, playOrder: 1 },
          { libraryFileId: two.id, discNumber: 1, trackNumber: 6, playOrder: 2 },
        ],
      };
      expect((await store.applyBookMetadata(update(book.id, refined))).filesUpdated).toBe(true);
      const after = await database.db
        .select()
        .from(audiobookFiles)
        .where(eq(audiobookFiles.bookId, book.id));
      const byId = new Map(
        after.map(({ libraryFileId, discNumber, trackNumber, playOrder }) => [
          libraryFileId,
          { discNumber, trackNumber, playOrder },
        ]),
      );
      expect(byId.get(one.id)).toEqual({ discNumber: 1, trackNumber: 5, playOrder: 2 });
      expect(byId.get(two.id)).toEqual({ discNumber: 1, trackNumber: 6, playOrder: 1 });
    });

    it('forgets a length that no longer holds (#417)', async () => {
      const folder = await root('/media/longer');
      await file(folder.id, 'Book/01 - One.mp3');
      const { store, book } = await scannedBook(folder.id, '/media/longer/Book');
      await store.applyBookMetadata(update(book.id, { durationMs: 60_000 }));
      const scan = () => store.scanRootFolder(folder.id, { subtitleFromFolder: false });
      await scan();
      expect((await bookRow(book.id)).durationMs).toBe(60_000);
      // A cover adds nothing to listen to.
      await file(folder.id, 'Book/cover.jpg');
      await scan();
      expect((await bookRow(book.id)).durationMs).toBe(60_000);
      await file(folder.id, 'Book/02 - Two.mp3');
      await scan();
      expect((await bookRow(book.id)).durationMs).toBeNull();

      await store.applyBookMetadata(update(book.id, { durationMs: 90_000 }));
      // One of the files could not be read this time.
      await store.applyBookMetadata(update(book.id, { durationMs: null }));
      expect((await bookRow(book.id)).durationMs).toBeNull();
    });

    it('writes nothing for a book that is gone', async () => {
      const folder = await root('/media/gone-book');
      await file(folder.id, 'Book/01 - One.mp3');
      const { store, book } = await scannedBook(folder.id, '/media/gone-book/Book');
      // The book row went away between the load and the apply.
      await database.db.delete(audiobooks).where(eq(audiobooks.id, book.id));
      const result = await store.applyBookMetadata(update(book.id, { durationMs: 1000 }));
      expect(result).toEqual({ updated: false, chaptersRewritten: false, linksRewritten: false, filesUpdated: false });
    });

    it('applies the same update twice and writes nothing the second time', async () => {
      const folder = await root('/media/idempotent-read');
      const one = await file(folder.id, 'Book/01 - One.mp3');
      const two = await file(folder.id, 'Book/02 - Two.mp3');
      const { store, book } = await scannedBook(folder.id, '/media/idempotent-read/Book');

      const metadata = emptyAudiobookMetadata();
      metadata.title = 'The Book';
      metadata.authors = ['An Author'];
      metadata.narrators = ['A Narrator'];
      metadata.genres = ['Fantasy'];
      const full = update(book.id, {
        metadata,
        durationMs: 90_000,
        chapters: {
          chapters: [{ startMs: 0, endMs: 45_000, title: 'One' }, { startMs: 45_000, endMs: 90_000, title: 'Two' }],
          source: 'file' as const,
        },
        files: [
          { libraryFileId: one.id, discNumber: null, trackNumber: 1, playOrder: 1 },
          { libraryFileId: two.id, discNumber: null, trackNumber: 2, playOrder: 2 },
        ],
      });

      const first = await store.applyBookMetadata(full);
      expect(first).toMatchObject({ updated: true, linksRewritten: true, chaptersRewritten: true, filesUpdated: false });
      const before = await bookRow(book.id);
      const chaptersBefore = await chaptersOf(book.id);

      const second = await store.applyBookMetadata(full);
      expect(second).toEqual({ updated: false, chaptersRewritten: false, linksRewritten: false, filesUpdated: false });
      expect(await bookRow(book.id)).toEqual(before);
      expect(await chaptersOf(book.id)).toEqual(chaptersBefore);
    });
  });

  describe('the settings', () => {
    it('answers the defaults when nothing is stored', async () => {
      const settings = createAudiobookSettingsStore(database.db);
      expect(await settings.get()).toEqual(DEFAULT_AUDIOBOOK_SETTINGS);
    });

    it('round-trips an edit, and falls back on a damaged value for that setting alone', async () => {
      const { db } = database;
      const settings = createAudiobookSettingsStore(db);
      // Annotated: an unannotated array literal widens 'audio_tags' to
      // string, and the union collapses to string[].
      const reordered: AudiobookMetadataSource[] = [
        ...DEFAULT_AUDIOBOOK_SETTINGS.metadataPrecedence.filter(
          (source): source is AudiobookMetadataSource => source !== 'audio_tags',
        ),
        'audio_tags',
      ];
      await settings.set({
        ...DEFAULT_AUDIOBOOK_SETTINGS,
        subtitleFromFolder: true,
        metadataPrecedence: reordered,
        playedFromPercent: 95,
      });
      expect(await settings.get()).toEqual({
        ...DEFAULT_AUDIOBOOK_SETTINGS,
        subtitleFromFolder: true,
        metadataPrecedence: reordered,
        playedFromPercent: 95,
      });

      // A precedence that drops a source is damaged: it falls back on the
      // default, and the setting beside it keeps its stored value (#404).
      await db
        .insert(schema.settings)
        .values({
          key: AUDIOBOOK_SETTING_KEYS.metadataPrecedence,
          value: ['folder_names'],
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: ['folder_names'], updatedAt: new Date() },
        });
      expect(await settings.get()).toEqual({
        ...DEFAULT_AUDIOBOOK_SETTINGS,
        subtitleFromFolder: true,
        metadataPrecedence: DEFAULT_AUDIOBOOK_SETTINGS.metadataPrecedence,
        playedFromPercent: 95,
      });
      await settings.set(DEFAULT_AUDIOBOOK_SETTINGS);
      expect(await settings.get()).toEqual(DEFAULT_AUDIOBOOK_SETTINGS);
    });
  });
});