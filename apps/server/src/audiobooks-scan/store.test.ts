/** The grouping writes the module's rows in SQL, so this needs Postgres, as in CI. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asc, eq, inArray } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createAudiobookScanStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const OFF = { subtitleFromFolder: false };

describe.skipIf(databaseUrl === undefined)('audiobook scan in Postgres (#404)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let nextInode = 10;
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

  /** Each test gets a root folder of its own: the store matches within one. */
  async function root(path: string) {
    const [row] = await database.db
      .insert(rootFolders)
      .values({ moduleId: 'audiobooks', path })
      .returning();
    return row!;
  }

  async function file(rootFolderId: string, path: string) {
    const inode = String(nextInode++);
    const [row] = await database.db
      .insert(libraryFiles)
      .values({
        rootFolderId,
        module: 'audiobooks',
        path,
        size: 5_000_000,
        modifiedAt: new Date(1_700_000_000_000 + Number(inode)),
        inode,
        device: '1',
      })
      .returning();
    return row!;
  }

  /** The books of one root folder, by the files that link them (#404's rule). */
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

  /** Everything the scan owns for one root folder, in a stable order. */
  async function snapshotOf(rootFolderId: string) {
    const books = await booksOf(rootFolderId);
    const ids = books.map(({ id }) => id);
    if (ids.length === 0) return { books, files: [], authors: [], narrators: [], series: [] };
    const [files, authors, narrators, series] = await Promise.all([
      database.db
        .select({
          id: audiobookFiles.id,
          bookId: audiobookFiles.bookId,
          role: audiobookFiles.role,
          discNumber: audiobookFiles.discNumber,
          trackNumber: audiobookFiles.trackNumber,
          playOrder: audiobookFiles.playOrder,
          path: libraryFiles.path,
        })
        .from(audiobookFiles)
        .innerJoin(libraryFiles, eq(audiobookFiles.libraryFileId, libraryFiles.id))
        .where(inArray(audiobookFiles.bookId, ids)),
      database.db
        .select({
          bookId: audiobookBookAuthors.bookId,
          name: audiobookAuthors.name,
          position: audiobookBookAuthors.position,
        })
        .from(audiobookBookAuthors)
        .innerJoin(audiobookAuthors, eq(audiobookBookAuthors.authorId, audiobookAuthors.id))
        .where(inArray(audiobookBookAuthors.bookId, ids)),
      database.db
        .select({
          bookId: audiobookBookNarrators.bookId,
          name: audiobookNarrators.name,
          position: audiobookBookNarrators.position,
        })
        .from(audiobookBookNarrators)
        .innerJoin(audiobookNarrators, eq(audiobookBookNarrators.narratorId, audiobookNarrators.id))
        .where(inArray(audiobookBookNarrators.bookId, ids)),
      database.db
        .select({
          bookId: audiobookBookSeries.bookId,
          name: audiobookSeries.name,
          sequence: audiobookBookSeries.sequence,
        })
        .from(audiobookBookSeries)
        .innerJoin(audiobookSeries, eq(audiobookBookSeries.seriesId, audiobookSeries.id))
        .where(inArray(audiobookBookSeries.bookId, ids)),
    ]);
    const byPath = <T extends { path?: string | null }>(rows: T[]) =>
      [...rows].sort((a, b) => ((a.path ?? '') < (b.path ?? '') ? -1 : 1));
    return { books, files: byPath(files), authors, narrators, series };
  }

  /** The credits of one book, in position order (#404 review). */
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

  it('makes two folders carrying the same ASIN two books (#404 review)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/reprints');
    await file(folder.id, 'Good Omens [B08N5WRWNW]/01 - Part 1.mp3');
    // The same ASIN in another folder — and in another case: reprints and
    // dirty data repeat ASINs, so the column is an index, not a unique.
    await file(folder.id, 'Good Omens Reprint [b08n5wrwnw]/01 - Part 1.mp3');

    const summary = await store.scanRootFolder(folder.id, OFF);
    expect(summary).toMatchObject({ files: 2, books: 2, booksAdded: 2 });

    const books = await booksOf(folder.id);
    expect(books).toHaveLength(2);
    // Compared by title, not by folder path: the bracketed token sorts
    // after the plain word, which says nothing about the books.
    expect(
      books
        .map(({ title, asin }) => ({ title, asin }))
        .sort((a, b) => (a.title < b.title ? -1 : 1)),
    ).toEqual([
      { title: 'Good Omens', asin: 'B08N5WRWNW' },
      { title: 'Good Omens Reprint', asin: 'B08N5WRWNW' },
    ]);
  });

  it('keeps the book when its folder is renamed under it (#404)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/rename');
    const moved = await file(
      folder.id,
      'Terry Pratchett/Going Postal [B0015T963C]/01 - Prologue.mp3',
    );

    const first = await store.scanRootFolder(folder.id, OFF);
    expect(first).toMatchObject({ books: 1, booksAdded: 1, filesAdded: 1 });
    const [book] = await booksOf(folder.id);
    expect(book!.path).toBe('/media/rename/Terry Pratchett/Going Postal [B0015T963C]');

    // The scanner keeps the file row across the move and records the new
    // path (#661), so the book is still matched by the files' links.
    await db
      .update(libraryFiles)
      .set({ path: 'Terry Pratchett/Going Postal 2/01 - Prologue.mp3' })
      .where(eq(libraryFiles.id, moved.id));

    const second = await store.scanRootFolder(folder.id, OFF);
    expect(second).toMatchObject({
      books: 1,
      booksAdded: 0,
      booksUpdated: 1,
      filesAdded: 0,
      filesUpdated: 0,
    });
    const after = await booksOf(folder.id);
    expect(after).toHaveLength(1);
    expect(after[0]!.id).toBe(book!.id);
    expect(after[0]!.path).toBe('/media/rename/Terry Pratchett/Going Postal 2');
  });

  it('writes nothing on a second scan of an unchanged library (#404)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/idempotent');
    await file(folder.id, 'Author/Book {Narrator One}/01 - One.mp3');
    await file(folder.id, 'Author/Book {Narrator One}/cover.png');

    const first = await store.scanRootFolder(folder.id, OFF);
    expect(first).toMatchObject({ books: 1, booksAdded: 1, filesAdded: 2 });
    const before = await snapshotOf(folder.id);

    const second = await store.scanRootFolder(folder.id, OFF);
    expect(second).toMatchObject({
      files: 2,
      books: 1,
      booksAdded: 0,
      booksUpdated: 0,
      filesAdded: 0,
      filesUpdated: 0,
      linksRewritten: 0,
      booksMarkedMissing: 0,
      booksRestored: 0,
    });
    expect(await snapshotOf(folder.id)).toEqual(before);
  });

  it('leaves the books of a root folder untouched when the scan sees no files (#404)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/unmounted');
    const a = await file(folder.id, 'Author/Book/01 - One.mp3');
    const b = await file(folder.id, 'Author/Book/02 - Two.mp3');
    await store.scanRootFolder(folder.id, OFF);

    // The mount came off: the scanner's first miss marks the files (#637).
    // The grouping must not read that as a lost library.
    await db
      .update(libraryFiles)
      .set({ missingSince: new Date() })
      .where(inArray(libraryFiles.id, [a.id, b.id]));

    const summary = await store.scanRootFolder(folder.id, OFF);
    expect(summary).toMatchObject({
      files: 0,
      books: 0,
      booksAdded: 0,
      booksUpdated: 0,
      booksMarkedMissing: 0,
      booksRestored: 0,
    });
    const books = await booksOf(folder.id);
    expect(books).toHaveLength(1);
    expect(books[0]!.missingSince).toBeNull();
  });

  it('flags the book whose files are gone, and restores it when they return (#404)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/missing');
    await file(folder.id, 'Book A/01 - One.mp3');
    const b = await file(folder.id, 'Book B/01 - One.mp3');
    await store.scanRootFolder(folder.id, OFF);

    // Book B's files go missing while the folder still holds Book A's, so
    // the empty-folder guard does not apply and B is flagged.
    await db.update(libraryFiles).set({ missingSince: new Date() }).where(eq(libraryFiles.id, b.id));
    const flagged = await store.scanRootFolder(folder.id, OFF);
    expect(flagged).toMatchObject({ files: 1, books: 1, booksMarkedMissing: 1 });
    const books = await booksOf(folder.id);
    const bookB = books.find(({ path }) => path === '/media/missing/Book B')!;
    const bookA = books.find(({ path }) => path === '/media/missing/Book A')!;
    expect(bookB.missingSince).not.toBeNull();
    expect(bookA.missingSince).toBeNull();

    // A later scan that still misses it flags it not again, and the stamp
    // stays the first miss's.
    const again = await store.scanRootFolder(folder.id, OFF);
    expect(again).toMatchObject({ booksMarkedMissing: 0, booksRestored: 0 });
    const stillMissing = (await booksOf(folder.id)).find(({ id }) => id === bookB.id)!;
    expect(stillMissing.missingSince).toEqual(bookB.missingSince);

    // The files come back: the book is restored, never deleted along the way.
    await db.update(libraryFiles).set({ missingSince: null }).where(eq(libraryFiles.id, b.id));
    const restored = await store.scanRootFolder(folder.id, OFF);
    expect(restored).toMatchObject({ books: 2, booksMarkedMissing: 0, booksRestored: 1 });
    const back = (await booksOf(folder.id)).find(({ id }) => id === bookB.id)!;
    expect(back.missingSince).toBeNull();
    expect(back.id).toBe(bookB.id);
  });

  it('keeps the credit order the folder names, and rewrites only on a change (#404 review)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/credits');
    const renamed = await file(
      folder.id,
      'Terry Pratchett & Neil Gaiman/Good Omens {Stephen Briggs} [B08N5WRWNW]/01 - Part 1.mp3',
    );

    const first = await store.scanRootFolder(folder.id, OFF);
    expect(first).toMatchObject({ books: 1, booksAdded: 1 });
    const [book] = await booksOf(folder.id);
    const credits = await creditsOf(book!.id);
    expect(credits.authors).toEqual([
      { name: 'Terry Pratchett', position: 1 },
      { name: 'Neil Gaiman', position: 2 },
    ]);
    expect(credits.narrators).toEqual([{ name: 'Stephen Briggs', position: 1 }]);

    // The credits are reused, not duplicated.
    const authorRows = await db
      .select({ id: audiobookAuthors.id })
      .from(audiobookAuthors)
      .where(inArray(audiobookAuthors.name, ['Terry Pratchett', 'Neil Gaiman']));
    expect(authorRows).toHaveLength(2);

    // A second scan of the same folder writes nothing — not even the order.
    const second = await store.scanRootFolder(folder.id, OFF);
    expect(second).toMatchObject({ linksRewritten: 0 });

    // The folder is renamed with the credits the other way round: the
    // book keeps its id — and its credits. A book that exists takes its
    // credits from the fold alone (#405 review): the grouping writes only
    // the path and the missing marks, and the read step renews the
    // credits from the folder names, its first source — read-real.test.ts
    // proves the swap end to end.
    await db
      .update(libraryFiles)
      .set({
        path: 'Neil Gaiman & Terry Pratchett/Good Omens {Stephen Briggs} [B08N5WRWNW]/01 - Part 1.mp3',
      })
      .where(eq(libraryFiles.id, renamed.id));
    const third = await store.scanRootFolder(folder.id, OFF);
    expect(third).toMatchObject({ books: 1, booksAdded: 0, linksRewritten: 0 });
    const kept = await creditsOf(book!.id);
    expect(kept.authors).toEqual([
      { name: 'Terry Pratchett', position: 1 },
      { name: 'Neil Gaiman', position: 2 },
    ]);
  });

  it('links the series folder with its sequence, and guesses nothing without one (#404)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/series');
    await file(folder.id, 'Isaac Asimov/Foundation/6. Foundation and Empire/01 - One.mp3');
    // Two folders above the book are author and series; one is only the
    // author, and "Vol 3" then stays part of the title.
    await file(folder.id, 'Isaac Asimov/Vol 3 - standalone/01 - One.mp3');

    const summary = await store.scanRootFolder(folder.id, OFF);
    expect(summary).toMatchObject({ books: 2, booksAdded: 2 });
    const books = await booksOf(folder.id);
    const inSeries = books.find(({ path }) => path === '/media/series/Isaac Asimov/Foundation/6. Foundation and Empire')!;
    const alone = books.find(({ path }) => path === '/media/series/Isaac Asimov/Vol 3 - standalone')!;
    expect(inSeries.title).toBe('Foundation and Empire');
    expect(alone.title).toBe('Vol 3 - standalone');

    const [seriesRows, aloneRows] = await Promise.all([
      db
        .select({ name: audiobookSeries.name, sequence: audiobookBookSeries.sequence })
        .from(audiobookBookSeries)
        .innerJoin(audiobookSeries, eq(audiobookBookSeries.seriesId, audiobookSeries.id))
        .where(eq(audiobookBookSeries.bookId, inSeries.id)),
      db
        .select({ id: audiobookBookSeries.bookId })
        .from(audiobookBookSeries)
        .where(eq(audiobookBookSeries.bookId, alone.id)),
    ]);
    expect(seriesRows).toEqual([{ name: 'Foundation', sequence: '6' }]);
    expect(aloneRows).toEqual([]);
  });

  it('seeds the publish date from the year and keeps a locked field (#404)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/year');
    const renamed = await file(folder.id, 'Author/(1980) - Good Omens/01 - One.mp3');

    await store.scanRootFolder(folder.id, OFF);
    const [book] = await booksOf(folder.id);
    expect(book!.title).toBe('Good Omens');
    expect(book!.publishDate).toBe('1980-01-01');
    expect(book!.publishPrecision).toBe('year');

    // A person locks the title; the folder gains another name and year.
    await db.update(audiobooks).set({ lockedFields: ['title'] }).where(eq(audiobooks.id, book!.id));
    await db
      .update(libraryFiles)
      .set({ path: 'Author/(1981) - Other Name/01 - One.mp3' })
      .where(eq(libraryFiles.id, renamed.id));

    const second = await store.scanRootFolder(folder.id, OFF);
    expect(second).toMatchObject({ books: 1, booksAdded: 0, booksUpdated: 1 });
    const after = (await booksOf(folder.id))[0]!;
    expect(after.title).toBe('Good Omens');
    // The year seeds the date only while none was reported (#407); a locked
    // title never changes, and the date keeps the year it was seeded from.
    expect(after.publishDate).toBe('1980-01-01');
    expect(after.publishPrecision).toBe('year');
    expect(after.path).toBe('/media/year/Author/(1981) - Other Name');
  });

  it('keeps a corrected play order across a rescan, and appends a new file (#408)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/corrected-order');
    const one = await file(folder.id, 'Book/01 - One.mp3');
    const two = await file(folder.id, 'Book/02 - Two.mp3');

    const first = await store.scanRootFolder(folder.id, OFF);
    expect(first).toMatchObject({ files: 2, books: 1, booksAdded: 1 });

    // A person corrected the order by hand — the second track first — and
    // locked it (#408).
    await db
      .update(audiobookFiles)
      .set({ playOrder: 2 })
      .where(eq(audiobookFiles.libraryFileId, one.id));
    await db
      .update(audiobookFiles)
      .set({ playOrder: 1 })
      .where(eq(audiobookFiles.libraryFileId, two.id));
    const [book] = await booksOf(folder.id);
    await db
      .update(audiobooks)
      .set({ lockedFields: ['playOrder'] })
      .where(eq(audiobooks.id, book!.id));

    // A new file joins the book: it takes the end of the corrected order,
    // highest + 1 — the folder's number would land inside an order a hand
    // set — and the corrected order stays (#408).
    await file(folder.id, 'Book/03 - Three.mp3');
    const second = await store.scanRootFolder(folder.id, OFF);
    expect(second).toMatchObject({ files: 3, books: 1, booksAdded: 0, filesAdded: 1 });

    const rows = await db
      .select({ path: libraryFiles.path, playOrder: audiobookFiles.playOrder })
      .from(audiobookFiles)
      .innerJoin(libraryFiles, eq(audiobookFiles.libraryFileId, libraryFiles.id))
      .where(eq(audiobookFiles.bookId, book!.id));
    const order = new Map(rows.map(({ path, playOrder }) => [path, playOrder]));
    expect(order.get('Book/02 - Two.mp3')).toBe(1);
    expect(order.get('Book/01 - One.mp3')).toBe(2);
    expect(order.get('Book/03 - Three.mp3')).toBe(3);
  });

  it('gives every new audio file of a corrected book its own number, and none to a cover or a sidecar (#408 review)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/corrected-order-many');
    const one = await file(folder.id, 'Book/01 - One.mp3');
    const two = await file(folder.id, 'Book/02 - Two.mp3');
    const three = await file(folder.id, 'Book/03 - Three.mp3');
    const four = await file(folder.id, 'Book/04 - Four.mp3');
    const five = await file(folder.id, 'Book/05 - Five.mp3');

    const first = await store.scanRootFolder(folder.id, OFF);
    expect(first).toMatchObject({ files: 5, books: 1, booksAdded: 1 });

    // A person corrected the order — reversed — and locked it (#408).
    const [book] = await booksOf(folder.id);
    const corrections: Array<[string, number]> = [
      [one.id, 5],
      [two.id, 4],
      [three.id, 3],
      [four.id, 2],
      [five.id, 1],
    ];
    for (const [libraryFileId, playOrder] of corrections) {
      await db
        .update(audiobookFiles)
        .set({ playOrder })
        .where(eq(audiobookFiles.libraryFileId, libraryFileId));
    }
    await db
      .update(audiobooks)
      .set({ lockedFields: ['playOrder'] })
      .where(eq(audiobooks.id, book!.id));

    // The review's scan: two more tracks, a cover and a sidecar. All four
    // used to take the one number the scan computed once — the cover and
    // the sidecar with them, roles unchecked. Each audio file counts up
    // one from the corrected order's highest; the two keep their nulls.
    await file(folder.id, 'Book/06 - Six.mp3');
    await file(folder.id, 'Book/07 - Seven.mp3');
    await file(folder.id, 'Book/folder.jpg');
    await file(folder.id, 'Book/reader.txt');
    const second = await store.scanRootFolder(folder.id, OFF);
    expect(second).toMatchObject({ files: 9, books: 1, filesAdded: 4 });

    const rows = await db
      .select({ path: libraryFiles.path, playOrder: audiobookFiles.playOrder })
      .from(audiobookFiles)
      .innerJoin(libraryFiles, eq(audiobookFiles.libraryFileId, libraryFiles.id))
      .where(eq(audiobookFiles.bookId, book!.id));
    const order = new Map(rows.map(({ path, playOrder }) => [path, playOrder]));
    // The corrected order stands.
    expect(order.get('Book/05 - Five.mp3')).toBe(1);
    expect(order.get('Book/01 - One.mp3')).toBe(5);
    // The new tracks take the end of it, one number each.
    expect(order.get('Book/06 - Six.mp3')).toBe(6);
    expect(order.get('Book/07 - Seven.mp3')).toBe(7);
    // The cover and the sidecar keep null.
    expect(order.get('Book/folder.jpg')).toBeNull();
    expect(order.get('Book/reader.txt')).toBeNull();
  });

  it('lets a file that moves in from another book join the end of a corrected order (#408 review)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/move-in');
    await file(folder.id, 'Book A/01 - One.mp3');
    const aTwo = await file(folder.id, 'Book A/02 - Two.mp3');
    const bThree = await file(folder.id, 'Book B/01 - Three.mp3');
    const bFour = await file(folder.id, 'Book B/02 - Four.mp3');

    const first = await store.scanRootFolder(folder.id, OFF);
    expect(first).toMatchObject({ files: 4, books: 2, booksAdded: 2 });

    const [bookA, bookB] = await booksOf(folder.id);

    // Book B's order is corrected — Four first — and locked (#408): its
    // highest is 2, so a file that joins must take 3.
    await db
      .update(audiobookFiles)
      .set({ playOrder: 2 })
      .where(eq(audiobookFiles.libraryFileId, bThree.id));
    await db
      .update(audiobookFiles)
      .set({ playOrder: 1 })
      .where(eq(audiobookFiles.libraryFileId, bFour.id));
    await db
      .update(audiobooks)
      .set({ lockedFields: ['playOrder'] })
      .where(eq(audiobooks.id, bookB!.id));

    // A file moves in from book A: the 2 it carried out of A's order
    // belongs to the order it left — and would land on top of Three's.
    // It joins the end of B's corrected order instead (#408 review).
    await db
      .update(libraryFiles)
      .set({ path: 'Book B/03 - Two.mp3' })
      .where(eq(libraryFiles.id, aTwo.id));
    const second = await store.scanRootFolder(folder.id, OFF);
    expect(second).toMatchObject({ files: 4, books: 2, filesAdded: 0, filesUpdated: 1 });

    const rows = await db
      .select({
        bookId: audiobookFiles.bookId,
        path: libraryFiles.path,
        playOrder: audiobookFiles.playOrder,
      })
      .from(audiobookFiles)
      .innerJoin(libraryFiles, eq(audiobookFiles.libraryFileId, libraryFiles.id))
      .where(eq(libraryFiles.rootFolderId, folder.id));
    const byPath = new Map(rows.map(({ path, bookId, playOrder }) => [path, { bookId, playOrder }]));
    expect(byPath.get('Book B/03 - Two.mp3')).toEqual({ bookId: bookB!.id, playOrder: 3 });
    expect(byPath.get('Book B/01 - Three.mp3')?.playOrder).toBe(2);
    expect(byPath.get('Book B/02 - Four.mp3')?.playOrder).toBe(1);
    // Book A keeps what is left, unrenumbered: a file that leaves never
    // renumbers what is left (#408).
    expect(byPath.get('Book A/01 - One.mp3')).toEqual({ bookId: bookA!.id, playOrder: 1 });
  });

  it('gives a second loose file a book of its own (#404 review)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/loose');
    await file(folder.id, 'Standalone.mp3');

    const first = await store.scanRootFolder(folder.id, OFF);
    expect(first).toMatchObject({ files: 1, books: 1, booksAdded: 1 });
    const [book] = await booksOf(folder.id);
    // A loose file's book stores its file's path: every loose book once
    // had the root folder as its path, and the match by path then took
    // the first loose book there (#404 review).
    expect(book!.path).toBe('/media/loose/Standalone.mp3');

    await file(folder.id, 'Second.mp3');
    const second = await store.scanRootFolder(folder.id, OFF);
    expect(second).toMatchObject({
      files: 2,
      books: 2,
      booksAdded: 1,
      booksUpdated: 0,
      filesAdded: 1,
      filesUpdated: 0,
    });

    const books = await booksOf(folder.id);
    expect(books.map(({ path, title }) => ({ path, title }))).toEqual([
      { path: '/media/loose/Second.mp3', title: 'Second' },
      { path: '/media/loose/Standalone.mp3', title: 'Standalone' },
    ]);
    // The first book keeps its id, and each file links its own book.
    const other = books.find(({ id }) => id !== book!.id)!;
    expect(other.title).toBe('Second');
    const links = await db
      .select({ bookId: audiobookFiles.bookId, path: libraryFiles.path })
      .from(audiobookFiles)
      .innerJoin(libraryFiles, eq(audiobookFiles.libraryFileId, libraryFiles.id))
      .where(eq(libraryFiles.rootFolderId, folder.id));
    expect(
      links
        .map(({ bookId, path }) => ({ bookId, path }))
        .sort((a, b) => (a.path < b.path ? -1 : 1)),
    ).toEqual([
      { bookId: other.id, path: 'Second.mp3' },
      { bookId: book!.id, path: 'Standalone.mp3' },
    ]);
  });

  it('separates two books a stray file merged, and stays separated (#404 review)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/stray');
    await file(folder.id, 'Book A/01 - One.mp3');
    const b = await file(folder.id, 'Book A/02 - Two.mp3');
    await file(folder.id, 'Book B/01 - One.mp3');

    const first = await store.scanRootFolder(folder.id, OFF);
    expect(first).toMatchObject({ books: 2, booksAdded: 2 });
    const books = await booksOf(folder.id);
    const bookA = books.find(({ path }) => path === '/media/stray/Book A')!;
    const bookB = books.find(({ path }) => path === '/media/stray/Book B')!;

    // A file moves out of Book A into the root folder: the scanner keeps
    // its row and its link (#661), so the loose group and the Book A
    // group both point at one book — the merge (#404 review).
    await db.update(libraryFiles).set({ path: '02 - Two.mp3' }).where(eq(libraryFiles.id, b.id));

    // One book is matched to only one group in a scan: the loose group
    // takes the book its file points at — and keeps its id — while the
    // Book A group, whose book is taken, gets a new one. The file it kept
    // is re-pointed to it, not duplicated, and the moved file settles as
    // the loose book's only track (#403, #404 review). Only the file that
    // stays behind is re-pointed: a file row that exists keeps its disc,
    // track and play order — those come from the fold alone (#405
    // review), and the moved file's row still points at the very book it
    // keeps.
    const split = await store.scanRootFolder(folder.id, OFF);
    expect(split).toMatchObject({ books: 3, booksAdded: 1, filesUpdated: 1 });
    const after = await booksOf(folder.id);
    expect(after).toHaveLength(3);
    const looseBook = after.find(({ path }) => path === '/media/stray/02 - Two.mp3')!;
    expect(looseBook.id).toBe(bookA.id);
    // The book keeps its title too: a book that exists takes its title
    // from the fold alone (#405 review) — the read step renews it from
    // the file's name, and this test stops at the grouping.
    expect(looseBook.title).toBe('Book A');
    const aBook = after.find(({ path }) => path === '/media/stray/Book A')!;
    expect(aBook.id).not.toBe(bookA.id);
    expect(aBook.title).toBe('Book A');
    // Book B is untouched: it keeps its id and its folder.
    const bBook = after.find(({ path }) => path === '/media/stray/Book B')!;
    expect(bBook.id).toBe(bookB.id);

    // A later scan of the settled library writes nothing — the merge
    // never overwrites itself again (#404 review).
    const again = await store.scanRootFolder(folder.id, OFF);
    expect(again).toMatchObject({
      books: 3,
      booksAdded: 0,
      booksUpdated: 0,
      filesAdded: 0,
      filesUpdated: 0,
      linksRewritten: 0,
      booksMarkedMissing: 0,
    });
  });

  it('gives each folder its own book back when a stray file merges and separates again (#404 review)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/stray-merge');
    await file(folder.id, 'A/B1/01 - One.mp3');
    await file(folder.id, 'A/B2/01 - One.mp3');
    await file(folder.id, 'A/B2/02 - Two.mp3');

    const first = await store.scanRootFolder(folder.id, OFF);
    expect(first).toMatchObject({ books: 2, booksAdded: 2 });
    const books = await booksOf(folder.id);
    const bookB1 = books.find(({ path }) => path === '/media/stray-merge/A/B1')!;
    const bookB2 = books.find(({ path }) => path === '/media/stray-merge/A/B2')!;

    // The stray file in A makes the whole of A one book: the folder holds
    // audio itself, so B1 and B2 are no books of their own anymore, and
    // the book holding the most files wins the merge (#404 review) —
    // B1's book is left with no files, at its path.
    const stray = await file(folder.id, 'A/x.mp3');
    const merged = await store.scanRootFolder(folder.id, OFF);
    expect(merged).toMatchObject({ books: 1, booksAdded: 0, booksMarkedMissing: 1 });

    // The stray file goes away: the folders separate again, and each
    // folder takes back the book that was in it — by its path, ahead of
    // the files' links, which point at the merged book (#404 review).
    await db.delete(libraryFiles).where(eq(libraryFiles.id, stray.id));
    const split = await store.scanRootFolder(folder.id, OFF);
    expect(split).toMatchObject({ books: 2, booksAdded: 0, booksMarkedMissing: 0 });
    const after = await booksOf(folder.id);
    expect(after).toHaveLength(2);
    const b1Book = after.find(({ path }) => path === '/media/stray-merge/A/B1')!;
    const b2Book = after.find(({ path }) => path === '/media/stray-merge/A/B2')!;
    // Both original ids, on their own paths — the edits and the listening
    // progress hang off them, not off the merged book's.
    expect(b1Book.id).toBe(bookB1.id);
    expect(b2Book.id).toBe(bookB2.id);
    expect(after.every(({ missingSince }) => missingSince === null)).toBe(true);

    // A later scan of the settled library writes nothing.
    const settled = await store.scanRootFolder(folder.id, OFF);
    expect(settled).toMatchObject({
      books: 2,
      booksAdded: 0,
      booksUpdated: 0,
      filesAdded: 0,
      filesUpdated: 0,
      linksRewritten: 0,
      booksMarkedMissing: 0,
      booksRestored: 0,
    });
  });

  it('keeps the books when the root folder is removed and added again (#404 review)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/readd');
    await file(folder.id, 'Author/Book/01 - One.mp3');
    await file(folder.id, 'Standalone.mp3');

    const first = await store.scanRootFolder(folder.id, OFF);
    expect(first).toMatchObject({ books: 2, booksAdded: 2 });
    const before = await booksOf(folder.id);
    const bookA = before.find(({ path }) => path === '/media/readd/Author/Book')!;
    const looseBook = before.find(({ path }) => path === '/media/readd/Standalone.mp3')!;

    // The folder goes away and comes back: its file rows cascade away
    // with it, the books stay, and only their paths say they are the
    // same books (#404 review) — the library must not double.
    await db.delete(rootFolders).where(eq(rootFolders.id, folder.id));
    const again = await root('/media/readd');
    await file(again.id, 'Author/Book/01 - One.mp3');
    await file(again.id, 'Standalone.mp3');

    const second = await store.scanRootFolder(again.id, OFF);
    expect(second).toMatchObject({
      files: 2,
      books: 2,
      booksAdded: 0,
      booksUpdated: 0,
      filesAdded: 2,
      filesUpdated: 0,
      booksMarkedMissing: 0,
    });
    const after = await booksOf(again.id);
    expect(after).toHaveLength(2);
    expect(after.map(({ id }) => id).sort()).toEqual([bookA.id, looseBook.id].sort());
    // The books carry no missing mark from the gap.
    expect(after.every(({ missingSince }) => missingSince === null)).toBe(true);
  });

  it('keeps a removed author while the field is locked (#404 review)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/locked-author');
    await file(folder.id, 'Terry Pratchett/Good Omens/01 - One.mp3');

    await store.scanRootFolder(folder.id, OFF);
    const [book] = await booksOf(folder.id);
    expect((await creditsOf(book!.id)).authors).toEqual([
      { name: 'Terry Pratchett', position: 1 },
    ]);

    // A person locks the authors and removes the one the scan wrote.
    await db
      .update(audiobooks)
      .set({ lockedFields: ['authors'] })
      .where(eq(audiobooks.id, book!.id));
    await db.delete(audiobookBookAuthors).where(eq(audiobookBookAuthors.bookId, book!.id));

    // The folder still names the author, but the field is locked: the
    // scan must not put the removed author back (#404 review).
    const second = await store.scanRootFolder(folder.id, OFF);
    expect(second).toMatchObject({ books: 1, booksAdded: 0, linksRewritten: 0 });
    expect((await creditsOf(book!.id)).authors).toEqual([]);
  });

  it('keeps an ASIN and a subtitle the folder does not name (#404 review)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/asin');
    const renamed = await file(folder.id, 'Good Omens [B0015T963C]/01 - One.mp3');

    await store.scanRootFolder(folder.id, OFF);
    const [book] = await booksOf(folder.id);
    expect(book!.asin).toBe('B0015T963C');
    // Matching (#409) gave the book a subtitle the folder never carried.
    await db.update(audiobooks).set({ subtitle: 'Unabridged' }).where(eq(audiobooks.id, book!.id));

    // The folder loses its ASIN token: the scan writes only a value the
    // folder has, so the ASIN and the subtitle stay (#404 review).
    await db
      .update(libraryFiles)
      .set({ path: 'Good Omens/01 - One.mp3' })
      .where(eq(libraryFiles.id, renamed.id));
    const second = await store.scanRootFolder(folder.id, OFF);
    expect(second).toMatchObject({ books: 1, booksAdded: 0 });
    const after = (await booksOf(folder.id))[0]!;
    expect(after.id).toBe(book!.id);
    expect(after.asin).toBe('B0015T963C');
    expect(after.subtitle).toBe('Unabridged');
  });

  it('answers the rescan target of a book, of a loose file, or nothing (#404)', async () => {
    const { db } = database;
    const store = createAudiobookScanStore(db);
    const folder = await root('/media/rescan');
    await file(folder.id, 'Author/Book/01 - One.mp3');
    await file(folder.id, 'Standalone.mp3');
    await store.scanRootFolder(folder.id, OFF);

    const books = await booksOf(folder.id);
    const nested = books.find(({ path }) => path === '/media/rescan/Author/Book')!;
    // A loose file's book stores its file's path (#404 review).
    const loose = books.find(({ path }) => path === '/media/rescan/Standalone.mp3')!;
    expect(await store.rescanTarget(nested.id)).toEqual({
      rootFolderId: folder.id,
      folder: 'Author/Book',
    });
    // The loose file's book sits in the root folder itself: the whole
    // folder's scan is its rescan.
    expect(await store.rescanTarget(loose.id)).toEqual({ rootFolderId: folder.id, folder: '' });
    expect(await store.rescanTarget(randomUUID())).toBeNull();

    // A book without files has nothing to rescan.
    const [orphan] = await db.insert(audiobooks).values({ title: 'Orphan' }).returning();
    expect(await store.rescanTarget(orphan!.id)).toBeNull();
  });
});