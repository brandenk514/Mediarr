/**
 * The editing store writes the module's rows in SQL, so this needs
 * Postgres, as in CI. The store is the hand on #408's corrections: an
 * edit writes and locks, a batch applies to all or to none, a rename
 * merges, a removal takes the links with the row — and the next scan
 * leaves every locked field where the hand put it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asc, eq, inArray } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import { emptyAudiobookMetadata } from '@mediarr/module-audiobooks';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createAudiobookScanStore } from '../audiobooks-scan/store.js';
import { createAudiobookEditStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const OFF = { subtitleFromFolder: false };

describe.skipIf(databaseUrl === undefined)('audiobook editing in Postgres (#408)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
  }, 60_000);
  afterAll(() => database?.close());

  const {
    audiobooks,
    audiobookAuthors,
    audiobookNarrators,
    audiobookSeries,
    audiobookBookAuthors,
    audiobookBookNarrators,
    audiobookBookSeries,
    audiobookFiles,
    libraryFiles,
    rootFolders,
  } = schema;

  /** Each test gets a root folder of its own: the tests work within one. */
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
    return { book: book!, files };
  }

  async function bookRow(bookId: string) {
    const [row] = await database.db.select().from(audiobooks).where(eq(audiobooks.id, bookId));
    return row!;
  }

  /**
   * The books of one root folder, by the files that link them (#404's
   * rule): the suite's tests share the database, so every query of more
   * than one book is scoped to its own folder.
   */
  async function booksOf(rootFolderId: string) {
    const linked = await database.db
      .selectDistinct({ bookId: audiobookFiles.bookId })
      .from(audiobookFiles)
      .innerJoin(libraryFiles, eq(audiobookFiles.libraryFileId, libraryFiles.id))
      .where(eq(libraryFiles.rootFolderId, rootFolderId));
    const ids = linked.map(({ bookId }) => bookId);
    if (ids.length === 0) return [];
    const rows = await database.db
      .select()
      .from(audiobooks)
      .where(inArray(audiobooks.id, ids));
    return rows.sort((a, b) => ((a.path ?? '') < (b.path ?? '') ? -1 : 1));
  }

  /** The credits of one book, in position order (#404 review). */
  async function creditsOf(bookId: string) {
    const [authors, narrators] = await Promise.all([
      database.db
        .select({ id: audiobookAuthors.id, name: audiobookAuthors.name, position: audiobookBookAuthors.position })
        .from(audiobookBookAuthors)
        .innerJoin(audiobookAuthors, eq(audiobookBookAuthors.authorId, audiobookAuthors.id))
        .where(eq(audiobookBookAuthors.bookId, bookId))
        .orderBy(asc(audiobookBookAuthors.position)),
      database.db
        .select({ id: audiobookNarrators.id, name: audiobookNarrators.name, position: audiobookBookNarrators.position })
        .from(audiobookBookNarrators)
        .innerJoin(audiobookNarrators, eq(audiobookBookNarrators.narratorId, audiobookNarrators.id))
        .where(eq(audiobookBookNarrators.bookId, bookId))
        .orderBy(asc(audiobookBookNarrators.position)),
    ]);
    return { authors, narrators };
  }

  async function seriesOf(bookId: string) {
    const rows = await database.db
      .select({ name: audiobookSeries.name, sequence: audiobookBookSeries.sequence })
      .from(audiobookBookSeries)
      .innerJoin(audiobookSeries, eq(audiobookBookSeries.seriesId, audiobookSeries.id))
      .where(eq(audiobookBookSeries.bookId, bookId));
    return rows.sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** The store under test, over the database of the suite. */
  function editStore() {
    return createAudiobookEditStore(database.db);
  }

  describe('editBook', () => {
    it('writes every field it names, and locks them (#408)', async () => {
      const folder = await root('/media/edit-all');
      await file(folder.id, 'Author/Book [B08N5WRWNW]/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/edit-all/Author/Book [B08N5WRWNW]');

      const edited = editStore();
      const dto = await edited.editBook(book.id, {
        title: 'Hand Title',
        subtitle: 'Hand Subtitle',
        description: 'Hand Description',
        publisher: 'Hand Publisher',
        publishDate: '2021-03-05',
        publishPrecision: 'day',
        language: 'en',
        // Upper-cased on the way in, the way the sidecar reads it (#405).
        asin: 'b08n5wrwnw',
        isbn: '9780000000001',
        explicit: true,
        abridged: true,
        genres: ['Fiction', 'Comedy'],
        tags: ['hand', 'edit'],
        authors: ['Terry Pratchett', 'Neil Gaiman'],
        narrators: ['Stephen Briggs'],
        series: [{ name: 'Chalkcircle', sequence: '1' }],
      });

      const after = await bookRow(book.id);
      expect(after.title).toBe('Hand Title');
      expect(after.subtitle).toBe('Hand Subtitle');
      expect(after.description).toBe('Hand Description');
      expect(after.publisher).toBe('Hand Publisher');
      expect(after.publishDate).toBe('2021-03-05');
      expect(after.publishPrecision).toBe('day');
      expect(after.language).toBe('en');
      expect(after.asin).toBe('B08N5WRWNW');
      expect(after.isbn).toBe('9780000000001');
      expect(after.explicit).toBe(true);
      expect(after.abridged).toBe(true);
      expect(after.genres).toEqual(['Fiction', 'Comedy']);
      expect(after.tags).toEqual(['hand', 'edit']);
      expect(after.lockedFields).toEqual([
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
      ]);
      expect(dto).toMatchObject({ id: book.id, title: 'Hand Title', asin: 'B08N5WRWNW' });

      const credits = await creditsOf(book.id);
      expect(credits.authors.map(({ name, position }) => ({ name, position }))).toEqual([
        { name: 'Terry Pratchett', position: 1 },
        { name: 'Neil Gaiman', position: 2 },
      ]);
      expect(credits.narrators.map(({ name, position }) => ({ name, position }))).toEqual([
        { name: 'Stephen Briggs', position: 1 },
      ]);
      expect(await seriesOf(book.id)).toEqual([{ name: 'Chalkcircle', sequence: '1' }]);
    });

    it('keeps every field it does not name, and locks only what it writes (#408)', async () => {
      const folder = await root('/media/edit-kept');
      await file(folder.id, 'Author/Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/edit-kept/Author/Book');

      await editStore().editBook(book.id, { title: 'Hand Title' });

      const after = await bookRow(book.id);
      expect(after.title).toBe('Hand Title');
      // The scan's values stand, and only the hand-written field locks.
      expect(after.lockedFields).toEqual(['title']);
      expect(after.asin).toBeNull();
      expect(after.tags).toEqual([]);
      expect(after.path).toBe('/media/edit-kept/Author/Book');
    });

    it('stores an empty text as null, so matching sees the field empty (#408 review)', async () => {
      const folder = await root('/media/empty-text');
      await file(folder.id, 'Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/empty-text/Book');

      // An empty text stores as null, not as one with nothing in it — the
      // matching (#409) sees the field as empty either way, and a stored
      // "" is not (#408 review).
      await editStore().editBook(book.id, {
        subtitle: '',
        publisher: '',
        language: '',
        asin: '',
        isbn: '',
      });

      const after = await bookRow(book.id);
      expect(after.subtitle).toBeNull();
      expect(after.publisher).toBeNull();
      expect(after.language).toBeNull();
      expect(after.asin).toBeNull();
      expect(after.isbn).toBeNull();
      // The hand still set them: they lock like any other edit.
      expect(after.lockedFields).toEqual(
        expect.arrayContaining(['subtitle', 'publisher', 'language', 'asin', 'isbn']),
      );
    });

    it('sanitizes the description on the way in, and stores null as null (#408)', async () => {
      const folder = await root('/media/edit-desc');
      await file(folder.id, 'Author/Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/edit-desc/Author/Book');

      await editStore().editBook(book.id, {
        description: '<p>A <script>alert(1)</script><b>bold</b> claim<!-- x --></p>',
      });
      expect((await bookRow(book.id)).description).toBe('A bold claim');

      // A second edit of the same text writes nothing new: the sanitized
      // form is the fixed point (#408).
      const edited = editStore();
      await edited.editBook(book.id, { description: 'A bold claim' });
      expect((await bookRow(book.id)).description).toBe('A bold claim');

      await edited.editBook(book.id, { description: null });
      expect((await bookRow(book.id)).description).toBeNull();

      // A description that cleans to nothing stores as null, the way the
      // other empty fields do (#408 review): `<p></p>` says the book has
      // no description, not one that holds an empty text.
      await edited.editBook(book.id, { description: '<p></p>' });
      expect((await bookRow(book.id)).description).toBeNull();
    });

    it('finds credits by their exact name, and creates the ones it does not know (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/edit-credits');
      await file(folder.id, 'Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/edit-credits/Book');

      // An author row of its own — with a sort name no edit touches.
      const [existing] = await db
        .insert(audiobookAuthors)
        .values({ name: 'Existing Author', sortName: 'Existing, Author' })
        .returning();

      const edited = editStore();
      await edited.editBook(book.id, { authors: ['Existing Author', 'Fresh Author'] });
      const credits = await creditsOf(book.id);
      expect(credits.authors.map(({ name, position }) => ({ name, position }))).toEqual([
        { name: 'Existing Author', position: 1 },
        { name: 'Fresh Author', position: 2 },
      ]);
      // The existing row is reused, not duplicated; the fresh one lands.
      const authorRows = await db
        .select({ id: audiobookAuthors.id })
        .from(audiobookAuthors)
        .where(inArray(audiobookAuthors.name, ['Existing Author', 'Fresh Author']));
      expect(authorRows).toHaveLength(2);
      expect(
        credits.authors.find(({ name }) => name === 'Existing Author')!.id,
      ).toBe(existing!.id);

      // A second edit reuses both rows again — the resolver is exact-name.
      await edited.editBook(book.id, { authors: ['Existing Author', 'Fresh Author'] });
      const again = await db
        .select({ id: audiobookAuthors.id })
        .from(audiobookAuthors)
        .where(inArray(audiobookAuthors.name, ['Existing Author', 'Fresh Author']));
      expect(again).toHaveLength(2);

      // An edit that sets the list empty clears the credits.
      await edited.editBook(book.id, { authors: [], narrators: [] });
      const cleared = await creditsOf(book.id);
      expect(cleared.authors).toEqual([]);
      expect(cleared.narrators).toEqual([]);
    });

    it('replaces the series it names, sequences included (#408)', async () => {
      const folder = await root('/media/edit-series');
      await file(folder.id, 'Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/edit-series/Book');

      const edited = editStore();
      await edited.editBook(book.id, {
        series: [
          { name: 'Foundation', sequence: '6' },
          { name: 'Robot', sequence: null },
        ],
      });
      expect(await seriesOf(book.id)).toEqual([
        { name: 'Foundation', sequence: '6' },
        { name: 'Robot', sequence: null },
      ]);

      // A second edit replaces the set — no leftover row, and the
      // sequence travels with the name.
      await edited.editBook(book.id, { series: [{ name: 'Foundation', sequence: '1' }] });
      expect(await seriesOf(book.id)).toEqual([{ name: 'Foundation', sequence: '1' }]);
    });
  });

  describe('setLocks', () => {
    it('replaces the lock list, and an empty list lifts every lock (#408)', async () => {
      const folder = await root('/media/locks');
      await file(folder.id, 'Author/Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/locks/Author/Book');

      const edited = editStore();
      await edited.editBook(book.id, { title: 'Hand Title' });
      expect((await bookRow(book.id)).lockedFields).toEqual(['title']);

      // The lock list is replaced, not merged: a field the list carries is
      // locked without being edited, and one it leaves out is free again.
      await edited.setLocks(book.id, ['description', 'tags']);
      expect((await bookRow(book.id)).lockedFields).toEqual(['description', 'tags']);

      // An empty list lifts every lock.
      await edited.setLocks(book.id, []);
      expect((await bookRow(book.id)).lockedFields).toEqual([]);
    });
  });

  describe('setPlayOrder', () => {
    it('corrects the play order and locks it (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/order');
      await file(folder.id, 'Book/01 - One.mp3');
      await file(folder.id, 'Book/02 - Two.mp3');
      await file(folder.id, 'Book/03 - Three.mp3');
      await file(folder.id, 'Book/cover.png');
      const { book, files } = await scannedBook(folder.id, '/media/order/Book');

      const audio = files.filter(({ role }) => role === 'audio');
      const cover = files.find(({ role }) => role === 'cover')!;
      expect(audio.map(({ playOrder }) => playOrder)).toEqual([1, 2, 3]);

      // The correction names the audio files in the order they should
      // play — first is 1 — and the file that does not play keeps null.
      const wanted = [audio[2]!.libraryFileId, audio[0]!.libraryFileId, audio[1]!.libraryFileId];
      const dto = await editStore().setPlayOrder(book.id, wanted);
      expect(dto.lockedFields).toContain('playOrder');

      const after = await db
        .select({ libraryFileId: audiobookFiles.libraryFileId, playOrder: audiobookFiles.playOrder })
        .from(audiobookFiles)
        .where(eq(audiobookFiles.bookId, book.id));
      const order = new Map(after.map(({ libraryFileId, playOrder }) => [libraryFileId, playOrder]));
      expect(order.get(wanted[0]!)).toBe(1);
      expect(order.get(wanted[1]!)).toBe(2);
      expect(order.get(wanted[2]!)).toBe(3);
      expect(order.get(cover.libraryFileId)).toBeNull();
      expect((await bookRow(book.id)).lockedFields).toContain('playOrder');
    });

    it('refuses a play order that is not the book\'s whole audio set (#408)', async () => {
      const folder = await root('/media/order-bad');
      await file(folder.id, 'Book/01 - One.mp3');
      await file(folder.id, 'Book/02 - Two.mp3');
      const { book, files } = await scannedBook(folder.id, '/media/order-bad/Book');
      const audio = files.filter(({ role }) => role === 'audio');

      const edited = editStore();
      // A partial order, a repeat, and a file that is not the book's —
      // each would leave the book's order guessing.
      for (const libraryFileIds of [
        [audio[0]!.libraryFileId],
        [audio[0]!.libraryFileId, audio[0]!.libraryFileId],
        [audio[0]!.libraryFileId, audio[1]!.libraryFileId, randomUUID()],
      ]) {
        await expect(edited.setPlayOrder(book.id, libraryFileIds)).rejects.toMatchObject({
          status: 400,
          code: 'invalid_play_order',
        });
      }
      // Nothing was written by the refusals.
      expect((await bookRow(book.id)).lockedFields).toEqual([]);
    });
  });

  describe('batchEdit', () => {
    it('applies to every named book, or to none (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/batch');
      await file(folder.id, 'Book A/01 - One.mp3');
      await file(folder.id, 'Book B/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      const summary = await scan.scanRootFolder(folder.id, OFF);
      expect(summary.books).toBe(2);

      const [bookA, bookB] = await booksOf(folder.id);

      // An unknown id fails the batch before anything is written.
      await expect(
        editStore().batchEdit({
          bookIds: [bookA!.id, bookB!.id, randomUUID()],
          set: { language: 'en' },
        }),
      ).rejects.toMatchObject({ status: 404, code: 'book_not_found' });
      expect((await bookRow(bookA!.id)).language).toBeNull();
      expect((await bookRow(bookB!.id)).language).toBeNull();

      const result = await editStore().batchEdit({
        bookIds: [bookA!.id, bookB!.id],
        set: { language: 'en' },
      });
      expect(result).toEqual({ updated: 2 });
      expect((await bookRow(bookA!.id)).language).toBe('en');
      expect((await bookRow(bookB!.id)).language).toBe('en');
      expect((await bookRow(bookA!.id)).lockedFields).toContain('language');
      expect((await bookRow(bookB!.id)).lockedFields).toContain('language');
    });

    it('sets and appends across the batch, locking every field it touches (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/batch-set-add');
      await file(folder.id, 'Book A/01 - One.mp3');
      await file(folder.id, 'Book B/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      await scan.scanRootFolder(folder.id, OFF);
      const [bookA, bookB] = await booksOf(folder.id);

      // Book A already carries the tag the batch appends: no repeat.
      await db
        .update(audiobooks)
        .set({ tags: ['x'] })
        .where(eq(audiobooks.id, bookA!.id));

      const result = await editStore().batchEdit({
        bookIds: [bookA!.id, bookB!.id],
        set: { language: 'en' },
        add: { tags: ['x', 'y'], authors: ['New Author'] },
      });
      expect(result).toEqual({ updated: 2 });

      for (const book of [bookA!, bookB!]) {
        const after = await bookRow(book.id);
        expect(after.language).toBe('en');
        expect(after.tags).toEqual(['x', 'y']);
        expect(after.lockedFields).toContain('language');
        expect(after.lockedFields).toContain('tags');
        expect(after.lockedFields).toContain('authors');
        const credits = await creditsOf(book.id);
        expect(credits.authors.map(({ name }) => name)).toEqual(['New Author']);
      }
    });
  });

  describe('edits at the same moment (#408 review)', () => {
    it('keeps every lock when three edits of one book run at once', async () => {
      const folder = await root('/media/concurrent');
      await file(folder.id, 'Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/concurrent/Book');

      // The review ran three edits of one book at once — publisher,
      // language, ISBN — and 20 of 20 times only one of the three locks
      // survived: every edit read the book before the others wrote, and
      // the last write carried the one lock it knew. With the row held,
      // the three take the locks one after another and every one lands.
      await Promise.all([
        editStore().editBook(book.id, { publisher: 'Ace Books' }),
        editStore().editBook(book.id, { language: 'en' }),
        editStore().editBook(book.id, { isbn: '9780000000001' }),
      ]);

      const after = await bookRow(book.id);
      expect(after.publisher).toBe('Ace Books');
      expect(after.language).toBe('en');
      expect(after.isbn).toBe('9780000000001');
      expect(after.lockedFields).toEqual(
        expect.arrayContaining(['publisher', 'language', 'isbn']),
      );
    });

    it('takes two batches of the same books in either order without losing a lock', async () => {
      const { db } = database;
      const folder = await root('/media/concurrent-batch');
      await file(folder.id, 'Book A/01 - One.mp3');
      await file(folder.id, 'Book B/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      await scan.scanRootFolder(folder.id, OFF);
      const [bookA, bookB] = await booksOf(folder.id);

      // The batches name the same books in opposite orders. The rows are
      // locked by id, so both take them in one order: neither blocks the
      // other, and neither lands between a read and its write.
      const [first, second] = await Promise.all([
        editStore().batchEdit({ bookIds: [bookA!.id, bookB!.id], set: { language: 'en' } }),
        editStore().batchEdit({ bookIds: [bookB!.id, bookA!.id], set: { publisher: 'Ace Books' } }),
      ]);
      expect(first).toEqual({ updated: 2 });
      expect(second).toEqual({ updated: 2 });
      for (const book of [bookA!, bookB!]) {
        const after = await bookRow(book.id);
        expect(after.language).toBe('en');
        expect(after.publisher).toBe('Ace Books');
        expect(after.lockedFields).toEqual(expect.arrayContaining(['language', 'publisher']));
      }
    });

    it('keeps a hand title against the read step writing the same book at once', async () => {
      const { db } = database;
      const folder = await root('/media/concurrent-scan');
      await file(folder.id, 'Book/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      await scan.scanRootFolder(folder.id, OFF);
      const [book] = await booksOf(folder.id);

      // A title saved while the read step writes the same book: the fold
      // used to write over it — the field stayed locked with the wrong
      // title. Both hold the row, so whichever commits second reads the
      // other's write, and the hand title is the one that stands.
      const metadata = emptyAudiobookMetadata();
      metadata.title = 'Fold Title';
      await Promise.all([
        editStore().editBook(book!.id, { title: 'Hand Title' }),
        scan.applyBookMetadata({
          bookId: book!.id,
          metadata,
          chapters: null,
          durationMs: null,
          files: [],
        }),
      ]);

      const after = await bookRow(book!.id);
      expect(after.title).toBe('Hand Title');
      expect(after.lockedFields).toContain('title');
    });
  });

  describe('authors', () => {
    it('renames an author, keeping the row and its links (#408)', async () => {
      const folder = await root('/media/rename-author');
      await file(folder.id, 'Old Name/Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/rename-author/Old Name/Book');

      const authorId = (await creditsOf(book.id)).authors[0]!.id;
      const renamed = await editStore().renameAuthor(authorId, { name: 'New Name', sortName: 'New, Name' });
      expect(renamed!.name).toBe('New Name');
      expect(renamed!.sortName).toBe('New, Name');

      // The link still points at the row, and the book locks its authors:
      // the fold still carries the old name from the folder.
      const credits = await creditsOf(book.id);
      expect(credits.authors.map(({ name }) => name)).toEqual(['New Name']);
      expect((await bookRow(book.id)).lockedFields).toContain('authors');
    });

    it('clears the sort name a rename carries null, and keeps one it leaves out (#408 review)', async () => {
      const { db } = database;
      const folder = await root('/media/sortname');
      // Names of their own: the suite shares one database, and a rename
      // onto a name another test left behind merges instead.
      await file(folder.id, 'Sort Test Author/Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/sortname/Sort Test Author/Book');
      const authorId = (await creditsOf(book.id)).authors[0]!.id;
      const sortNameOf = async () => {
        const [row] = await db
          .select({ sortName: audiobookAuthors.sortName })
          .from(audiobookAuthors)
          .where(eq(audiobookAuthors.id, authorId));
        return row!.sortName;
      };

      const edited = editStore();
      await edited.renameAuthor(authorId, { name: 'Sort Test Author One', sortName: 'Sort, One' });
      expect(await sortNameOf()).toBe('Sort, One');

      // The schema says null clears the sort name: `?? source.sortName`
      // kept the old one behind a null (#408 review) — and the route
      // tests' store stand-in could not notice. An absent sort name
      // keeps the stored one; the two must not be confused.
      await edited.renameAuthor(authorId, { name: 'Sort Test Author Two', sortName: null });
      expect(await sortNameOf()).toBeNull();

      await edited.renameAuthor(authorId, { name: 'Sort Test Author Three', sortName: 'Sort, Three' });
      await edited.renameAuthor(authorId, { name: 'Sort Test Author Four' });
      expect(await sortNameOf()).toBe('Sort, Three');
    });

    it('merges an author into the row that already carries the name (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/merge-author');
      await file(folder.id, 'Book One/01 - One.mp3');
      await file(folder.id, 'Book Two/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      await scan.scanRootFolder(folder.id, OFF);
      const [bookOne, bookTwo] = await booksOf(folder.id);

      // Two author rows: book one carries both (source first), book two
      // carries only the source.
      const [source] = await db.insert(audiobookAuthors).values({ name: 'Duplicate Name' }).returning();
      const [target] = await db.insert(audiobookAuthors).values({ name: 'Kept Name' }).returning();
      await db.insert(audiobookBookAuthors).values([
        { bookId: bookOne!.id, authorId: source!.id, position: 1 },
        { bookId: bookOne!.id, authorId: target!.id, position: 2 },
        { bookId: bookTwo!.id, authorId: source!.id, position: 1 },
      ]);

      const edited = editStore();
      const merged = await edited.renameAuthor(source!.id, { name: 'Kept Name' });
      expect(merged!.id).toBe(target!.id);

      // The row that gave its name up is gone; book one keeps one link,
      // at the earlier of the two positions; book two's link moved over.
      const rows = await db
        .select({ id: audiobookAuthors.id })
        .from(audiobookAuthors)
        .where(inArray(audiobookAuthors.name, ['Duplicate Name', 'Kept Name']));
      expect(rows).toHaveLength(1);
      const one = await creditsOf(bookOne!.id);
      expect(one.authors.map(({ id, name, position }) => ({ id, name, position }))).toEqual([
        { id: target!.id, name: 'Kept Name', position: 1 },
      ]);
      const two = await creditsOf(bookTwo!.id);
      expect(two.authors.map(({ id, name }) => ({ id, name }))).toEqual([
        { id: target!.id, name: 'Kept Name' },
      ]);
      // Both touched books lock their authors: the fold must not rewrite.
      expect((await bookRow(bookOne!.id)).lockedFields).toContain('authors');
      expect((await bookRow(bookTwo!.id)).lockedFields).toContain('authors');
    });

    it('keeps the position a book carries when the other row has none (#408 review)', async () => {
      const { db } = database;
      const folder = await root('/media/merge-position');
      await file(folder.id, 'Book/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      await scan.scanRootFolder(folder.id, OFF);
      const [book] = await booksOf(folder.id);

      // The book carries the renaming row at a position and the keeping
      // row unpositioned: the position survives the merge — the way the
      // series sequence does (#408 review) — and the credit does not
      // slide to the end of the list.
      const [source] = await db
        .insert(audiobookAuthors)
        .values({ name: 'Position Source' })
        .returning();
      const [target] = await db
        .insert(audiobookAuthors)
        .values({ name: 'Position Kept' })
        .returning();
      await db.insert(audiobookBookAuthors).values([
        { bookId: book!.id, authorId: source!.id, position: 2 },
        { bookId: book!.id, authorId: target!.id, position: null },
      ]);

      const merged = await editStore().renameAuthor(source!.id, { name: 'Position Kept' });
      expect(merged!.id).toBe(target!.id);
      const credits = await creditsOf(book!.id);
      expect(credits.authors.map(({ id, name, position }) => ({ id, name, position }))).toEqual([
        { id: target!.id, name: 'Position Kept', position: 2 },
      ]);
      expect((await bookRow(book!.id)).lockedFields).toContain('authors');
    });

    it('refuses an unknown author, and removes a known one with its links (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/delete-author');
      await file(folder.id, 'Author/Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/delete-author/Author/Book');
      const authorId = (await creditsOf(book.id)).authors[0]!.id;

      const edited = editStore();
      await expect(edited.renameAuthor(randomUUID(), { name: 'x' })).rejects.toMatchObject({
        status: 404,
        code: 'author_not_found',
      });

      // The removal locks the book before the row goes — the fold still
      // carries the name — and the links go with the row by the cascade.
      await edited.deleteAuthor(authorId);
      const rows = await db
        .select({ id: audiobookAuthors.id })
        .from(audiobookAuthors)
        .where(eq(audiobookAuthors.id, authorId));
      expect(rows).toHaveLength(0);
      const links = await db
        .select({ bookId: audiobookBookAuthors.bookId })
        .from(audiobookBookAuthors)
        .where(eq(audiobookBookAuthors.bookId, book.id));
      expect(links).toHaveLength(0);
      expect((await bookRow(book.id)).lockedFields).toContain('authors');

      // An author no book carries removes without touching any book.
      const [alone] = await db.insert(audiobookAuthors).values({ name: 'Alone' }).returning();
      await edited.deleteAuthor(alone!.id);
      expect((await bookRow(book.id)).lockedFields).toEqual(['authors']);
    });
  });

  describe('narrators and series', () => {
    it('merges a narrator the same way as an author (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/merge-narrator');
      await file(folder.id, 'Book One/01 - One.mp3');
      await file(folder.id, 'Book Two/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      await scan.scanRootFolder(folder.id, OFF);
      const [bookOne, bookTwo] = await booksOf(folder.id);

      const [source] = await db.insert(audiobookNarrators).values({ name: 'Duplicate' }).returning();
      const [target] = await db.insert(audiobookNarrators).values({ name: 'Kept' }).returning();
      await db.insert(audiobookBookNarrators).values([
        { bookId: bookOne!.id, narratorId: source!.id, position: 1 },
        { bookId: bookOne!.id, narratorId: target!.id, position: 2 },
        { bookId: bookTwo!.id, narratorId: source!.id, position: 1 },
      ]);

      const merged = await editStore().renameNarrator(source!.id, { name: 'Kept' });
      expect(merged!.id).toBe(target!.id);
      const one = await creditsOf(bookOne!.id);
      expect(one.narrators.map(({ id, name, position }) => ({ id, name, position }))).toEqual([
        { id: target!.id, name: 'Kept', position: 1 },
      ]);
      const two = await creditsOf(bookTwo!.id);
      expect(two.narrators.map(({ id }) => id)).toEqual([target!.id]);
      expect((await bookRow(bookOne!.id)).lockedFields).toContain('narrators');
      expect((await bookRow(bookTwo!.id)).lockedFields).toContain('narrators');
    });

    it('keeps the position a narrator credit carries when the other row has none (#408 review)', async () => {
      const { db } = database;
      const folder = await root('/media/merge-narrator-position');
      await file(folder.id, 'Book/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      await scan.scanRootFolder(folder.id, OFF);
      const [book] = await booksOf(folder.id);

      // The credit position survives the merge the way the author merge
      // keeps it (#408 review): the carrying row's position stands when
      // the other row has none.
      const [source] = await db
        .insert(audiobookNarrators)
        .values({ name: 'Position Voice Source' })
        .returning();
      const [target] = await db
        .insert(audiobookNarrators)
        .values({ name: 'Position Voice Kept' })
        .returning();
      await db.insert(audiobookBookNarrators).values([
        { bookId: book!.id, narratorId: source!.id, position: 2 },
        { bookId: book!.id, narratorId: target!.id, position: null },
      ]);

      const merged = await editStore().renameNarrator(source!.id, { name: 'Position Voice Kept' });
      expect(merged!.id).toBe(target!.id);
      const credits = await creditsOf(book!.id);
      expect(credits.narrators.map(({ id, name, position }) => ({ id, name, position }))).toEqual([
        { id: target!.id, name: 'Position Voice Kept', position: 2 },
      ]);
      expect((await bookRow(book!.id)).lockedFields).toContain('narrators');
    });

    it('removes a narrator with its links, locking the books (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/delete-narrator');
      await file(folder.id, 'Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/delete-narrator/Book');
      const [narrator] = await db.insert(audiobookNarrators).values({ name: 'Reader' }).returning();
      await db
        .insert(audiobookBookNarrators)
        .values({ bookId: book.id, narratorId: narrator!.id, position: 1 });

      await editStore().deleteNarrator(narrator!.id);
      const rows = await db
        .select({ id: audiobookNarrators.id })
        .from(audiobookNarrators)
        .where(eq(audiobookNarrators.id, narrator!.id));
      expect(rows).toHaveLength(0);
      const links = await db
        .select()
        .from(audiobookBookNarrators)
        .where(eq(audiobookBookNarrators.bookId, book.id));
      expect(links).toHaveLength(0);
      expect((await bookRow(book.id)).lockedFields).toContain('narrators');
    });

    it('merges a series, keeping the surviving row\'s sequence (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/merge-series');
      await file(folder.id, 'Book One/01 - One.mp3');
      await file(folder.id, 'Book Two/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      await scan.scanRootFolder(folder.id, OFF);
      const [bookOne, bookTwo] = await booksOf(folder.id);

      const [source] = await db.insert(audiobookSeries).values({ name: 'Old Series' }).returning();
      const [target] = await db.insert(audiobookSeries).values({ name: 'New Series' }).returning();
      await db.insert(audiobookBookSeries).values([
        { bookId: bookOne!.id, seriesId: source!.id, sequence: '1' },
        { bookId: bookOne!.id, seriesId: target!.id, sequence: '2' },
        { bookId: bookTwo!.id, seriesId: source!.id, sequence: null },
      ]);

      const merged = await editStore().renameSeries(source!.id, { name: 'New Series' });
      expect(merged!.id).toBe(target!.id);
      // Series links carry no position: book one keeps the surviving
      // row's link at its own sequence, and book two's link moved over.
      expect(await seriesOf(bookOne!.id)).toEqual([{ name: 'New Series', sequence: '2' }]);
      expect(await seriesOf(bookTwo!.id)).toEqual([{ name: 'New Series', sequence: null }]);
      const rows = await db
        .select({ id: audiobookSeries.id })
        .from(audiobookSeries)
        .where(inArray(audiobookSeries.name, ['Old Series', 'New Series']));
      expect(rows).toHaveLength(1);
      expect((await bookRow(bookOne!.id)).lockedFields).toContain('series');
      expect((await bookRow(bookTwo!.id)).lockedFields).toContain('series');
    });

    it('keeps the sequence a book carries when the other row has none (#408 review)', async () => {
      const { db } = database;
      const folder = await root('/media/merge-series-sequence');
      await file(folder.id, 'Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/merge-series-sequence/Book');

      // The book belongs to "Saga" at 3 and to "The Saga" without a
      // number. Merging the two used to end with no number at all — the
      // sequence that exists is the one that survives (#408 review).
      const [saga] = await db.insert(audiobookSeries).values({ name: 'Saga' }).returning();
      const [theSaga] = await db.insert(audiobookSeries).values({ name: 'The Saga' }).returning();
      await db.insert(audiobookBookSeries).values([
        { bookId: book.id, seriesId: saga!.id, sequence: '3' },
        { bookId: book.id, seriesId: theSaga!.id, sequence: null },
      ]);

      await editStore().renameSeries(saga!.id, { name: 'The Saga' });
      expect(await seriesOf(book.id)).toEqual([{ name: 'The Saga', sequence: '3' }]);
    });

    it('removes a series with its links, locking the books (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/delete-series');
      await file(folder.id, 'Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/delete-series/Book');
      const [series] = await db.insert(audiobookSeries).values({ name: 'Cycle' }).returning();
      await db
        .insert(audiobookBookSeries)
        .values({ bookId: book.id, seriesId: series!.id, sequence: '1' });

      await editStore().deleteSeries(series!.id);
      const rows = await db
        .select({ id: audiobookSeries.id })
        .from(audiobookSeries)
        .where(eq(audiobookSeries.id, series!.id));
      expect(rows).toHaveLength(0);
      const links = await db
        .select()
        .from(audiobookBookSeries)
        .where(eq(audiobookBookSeries.bookId, book.id));
      expect(links).toHaveLength(0);
      expect((await bookRow(book.id)).lockedFields).toContain('series');
    });
  });

  describe('tags and genres', () => {
    it('renames a tag across the library, merging a repeat (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/rename-tag');
      await file(folder.id, 'Book A/01 - One.mp3');
      await file(folder.id, 'Book B/01 - One.mp3');
      await file(folder.id, 'Book C/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      await scan.scanRootFolder(folder.id, OFF);
      const [bookA, bookB, bookC] = await booksOf(folder.id);

      // Book A carries the old value, book B carries both — the rename
      // merges them there — and book C carries neither.
      await db.update(audiobooks).set({ tags: ['old'] }).where(eq(audiobooks.id, bookA!.id));
      await db.update(audiobooks).set({ tags: ['old', 'new'] }).where(eq(audiobooks.id, bookB!.id));

      const result = await editStore().renameTags('old', 'new');
      expect(result).toEqual({ updated: 2 });
      expect((await bookRow(bookA!.id)).tags).toEqual(['new']);
      expect((await bookRow(bookB!.id)).tags).toEqual(['new']);
      expect((await bookRow(bookC!.id)).tags).toEqual([]);
      // Every touched book locks its tags: the fold must not rewrite.
      expect((await bookRow(bookA!.id)).lockedFields).toContain('tags');
      expect((await bookRow(bookB!.id)).lockedFields).toContain('tags');
      expect((await bookRow(bookC!.id)).lockedFields).toEqual([]);
    });

    it('removes a tag from every book that carries it (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/remove-tag');
      await file(folder.id, 'Book A/01 - One.mp3');
      await file(folder.id, 'Book B/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      await scan.scanRootFolder(folder.id, OFF);
      const [bookA, bookB] = await booksOf(folder.id);
      await db.update(audiobooks).set({ tags: ['gone', 'kept'] }).where(eq(audiobooks.id, bookA!.id));

      expect(await editStore().removeTag('gone')).toEqual({ updated: 1 });
      expect((await bookRow(bookA!.id)).tags).toEqual(['kept']);
      expect((await bookRow(bookA!.id)).lockedFields).toContain('tags');
      // The book that never carried the tag is untouched, lock and all.
      expect((await bookRow(bookB!.id)).tags).toEqual([]);
      expect((await bookRow(bookB!.id)).lockedFields).toEqual([]);

      // A value no book carries is a no-op, the same one a repeated
      // request makes (#408).
      expect(await editStore().removeTag('gone')).toEqual({ updated: 0 });
    });

    it('renames and removes genres the same way (#408)', async () => {
      const { db } = database;
      const folder = await root('/media/rename-genre');
      await file(folder.id, 'Book A/01 - One.mp3');
      await file(folder.id, 'Book B/01 - One.mp3');
      const scan = createAudiobookScanStore(db);
      await scan.scanRootFolder(folder.id, OFF);
      const [bookA, bookB] = await booksOf(folder.id);
      await db.update(audiobooks).set({ genres: ['old'] }).where(eq(audiobooks.id, bookA!.id));
      await db.update(audiobooks).set({ genres: ['old', 'new'] }).where(eq(audiobooks.id, bookB!.id));

      expect(await editStore().renameGenres('old', 'new')).toEqual({ updated: 2 });
      expect((await bookRow(bookA!.id)).genres).toEqual(['new']);
      expect((await bookRow(bookB!.id)).genres).toEqual(['new']);
      expect((await bookRow(bookA!.id)).lockedFields).toContain('genres');

      expect(await editStore().removeGenre('new')).toEqual({ updated: 2 });
      expect((await bookRow(bookA!.id)).genres).toEqual([]);
      expect((await bookRow(bookB!.id)).genres).toEqual([]);
    });

    it('renaming a value to its own name changes nothing and locks nothing (#408 review)', async () => {
      const { db } = database;
      const folder = await root('/media/rename-self');
      await file(folder.id, 'Book/01 - One.mp3');
      const { book } = await scannedBook(folder.id, '/media/rename-self/Book');
      await db
        .update(audiobooks)
        .set({ tags: ['Fantasy'], genres: ['Epic'] })
        .where(eq(audiobooks.id, book.id));

      // The review's repro: {"from":"Fantasy","to":"Fantasy"} took
      // "Fantasy" off every book that had it and locked the field, so a
      // rescan did not bring it back. Renaming a value to its own name
      // answers zero and touches nothing — value, lock and all.
      expect(await editStore().renameTags('Fantasy', 'Fantasy')).toEqual({ updated: 0 });
      expect(await editStore().renameGenres('Epic', 'Epic')).toEqual({ updated: 0 });

      const after = await bookRow(book.id);
      expect(after.tags).toEqual(['Fantasy']);
      expect(after.genres).toEqual(['Epic']);
      expect(after.lockedFields).toEqual([]);
    });
  });

  it('an edit survives the next scan (#408)', async () => {
    const { db } = database;
    const folder = await root('/media/rescan');
    const moved = await file(folder.id, 'Author/Good Omens [B08N5WRWNW]/01 - One.mp3');
    const scan = createAudiobookScanStore(db);
    await scan.scanRootFolder(folder.id, OFF);
    const [book] = await booksOf(folder.id);

    const edited = editStore();
    await edited.editBook(book!.id, { title: 'Hand Title', asin: 'b08n5wrwnw' });

    // The folder is renamed under the book: the fold now carries another
    // title and another ASIN, and neither may land over the edit.
    await db
      .update(libraryFiles)
      .set({ path: 'Author/Other Name [B0000000]/01 - One.mp3' })
      .where(eq(libraryFiles.id, moved.id));
    await scan.scanRootFolder(folder.id, OFF);

    const after = await bookRow(book!.id);
    expect(after.title).toBe('Hand Title');
    expect(after.asin).toBe('B08N5WRWNW');
    expect(after.lockedFields).toEqual(expect.arrayContaining(['title', 'asin']));
    // The path is the scan's own, not a locked field.
    expect(after.path).toBe('/media/rescan/Author/Other Name [B0000000]');
  });
});