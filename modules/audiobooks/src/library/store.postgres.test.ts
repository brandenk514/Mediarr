/**
 * The browse store against a real Postgres (#411 review): the scan and edit
 * stores test their SQL the same way, because half of this store is SQL a
 * recording driver cannot answer — the empty author pages the review found
 * had passed the SQL-text tests. The review's own points are the tests
 * here: the page credits, the series sequences, the names an edit leaves
 * behind, the filters that did nothing, the decade /filters offers, and the
 * folder path the lists must not carry. The cover's address and its source
 * came with the #826 review and are tested here too, as SQL a recording
 * driver cannot answer. Skipped when TEST_DATABASE_URL is unset, as in CI it
 * is set.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb, runMigrations, schema, type MediarrDb } from '@mediarr/db';
import { createAudiobookLibraryStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(databaseUrl === undefined)('audiobooks library store in Postgres (#411)', () => {
  let database: { db: MediarrDb; close(): Promise<void> };
  let store: ReturnType<typeof createAudiobookLibraryStore>;

  beforeAll(async () => {
    // A database of its own on the server of the URL, dropped on close —
    // the scanner's test-stores helper's rule, which the scan and edit
    // store tests run on.
    const name = `mediarr_test_${randomUUID().replaceAll('-', '')}`;
    const admin = createDb(databaseUrl!);
    await admin.$client.unsafe(`create database ${name}`);
    const own = new URL(databaseUrl!);
    own.pathname = `/${name}`;
    const db = createDb(own.href);
    await runMigrations(db);
    database = {
      db,
      async close() {
        await db.$client.end();
        await admin.$client.unsafe(`drop database ${name}`);
        await admin.$client.end();
      },
    };
    store = createAudiobookLibraryStore(db);
  }, 60_000);

  afterAll(() => database?.close());

  const {
    artwork,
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

  /** Each test gets a root folder of its own, like the edit store tests. */
  async function root(token: string) {
    const [row] = await database.db
      .insert(rootFolders)
      .values({ moduleId: 'audiobooks', path: `/data/audiobooks/${token}` })
      .returning();
    return row!;
  }

  async function book(token: string, overrides: Partial<typeof audiobooks.$inferInsert> = {}) {
    const [row] = await database.db
      .insert(audiobooks)
      .values({ title: `Book ${token}`, path: `/data/audiobooks/${token}`, ...overrides })
      .returning();
    return row!;
  }

  /** A book's audio file in a root folder; gone marks it as the scanner saw it leave (#637). */
  async function audioFile(
    bookId: string,
    rootFolderId: string,
    token: string,
    { gone = false, size = 5_000_000 } = {},
  ) {
    const [row] = await database.db
      .insert(libraryFiles)
      .values({
        rootFolderId,
        module: 'audiobooks',
        path: `/data/audiobooks/${token}/${token}.m4b`,
        size,
        modifiedAt: new Date(1_700_000_000_000),
        inode: randomUUID(),
        device: '1',
        ...(gone ? { goneAt: new Date(1_700_000_500_000) } : {}),
      })
      .returning();
    await database.db
      .insert(audiobookFiles)
      .values({ bookId, libraryFileId: row!.id, role: 'audio', playOrder: 1 });
    return row!;
  }

  async function author(token: string) {
    const [row] = await database.db
      .insert(audiobookAuthors)
      .values({ name: `Author ${token}` })
      .returning();
    return row!;
  }

  async function narrator(token: string) {
    const [row] = await database.db
      .insert(audiobookNarrators)
      .values({ name: `Reader ${token}` })
      .returning();
    return row!;
  }

  async function series(token: string) {
    const [row] = await database.db
      .insert(audiobookSeries)
      .values({ name: `Series ${token}` })
      .returning();
    return row!;
  }

  async function linkAuthor(bookId: string, authorId: string, position: number | null) {
    await database.db
      .insert(audiobookBookAuthors)
      .values({ bookId, authorId, position });
  }

  async function linkNarrator(bookId: string, narratorId: string, position: number | null) {
    await database.db
      .insert(audiobookBookNarrators)
      .values({ bookId, narratorId, position });
  }

  async function linkSeries(bookId: string, seriesId: string, sequence: string | null) {
    await database.db
      .insert(audiobookBookSeries)
      .values({ bookId, seriesId, sequence });
  }

  it('answers a book list with its authors in credit order, its series with their sequences, and no folder path', async () => {
    const [first, second, mid] = await Promise.all([
      author('CRED-A'),
      author('CRED-B'),
      series('CRED-S'),
    ]);
    const theBook = await book('CRED-T', { publisher: 'Cred Press' });
    // Credit order is the link's position (#404): the second author first.
    await linkAuthor(theBook.id, first!.id, 2);
    await linkAuthor(theBook.id, second!.id, 1);
    await linkSeries(theBook.id, mid!.id, '2');

    const answer = await store.getBooks({ q: 'Book CRED-T' });
    expect(answer).toHaveLength(1);
    const listed = answer[0]!;
    // The acceptance point: list answers carry no folder path at all — the
    // book has one, the list must not say it (#411 review).
    expect(listed).not.toHaveProperty('path');
    expect(listed.title).toBe('Book CRED-T');
    // The authors the tile shows, in credit order — id and name.
    expect(listed.authors).toEqual([
      { id: second!.id, name: 'Author CRED-B' },
      { id: first!.id, name: 'Author CRED-A' },
    ]);
    // The first series with its number — "Book 2" (#411 review).
    expect(listed.series).toEqual([{ id: mid!.id, name: 'Series CRED-S', sequence: '2' }]);

    // The detail keeps the path and answers the series with the sequence.
    const detail = await store.getBook(theBook.id);
    expect(detail?.book.path).toBe(`/data/audiobooks/CRED-T`);
    expect(detail?.series).toEqual([{ id: mid!.id, name: 'Series CRED-S', sequence: '2' }]);
  });

  it('answers a series page in sequence order and every book with the sequence it holds', async () => {
    const discworld = await series('SEQ-S');
    const titles: string[] = [];
    for (const [token, sequence] of [
      ['SEQ-10', '10'],
      ['SEQ-2', '2'],
      ['SEQ-1', '1'],
      ['SEQ-NONE', null],
    ] as const) {
      const theBook = await book(token);
      await linkSeries(theBook.id, discworld!.id, sequence);
      titles.push(theBook.title);
    }

    const answer = await store.getSeriesWithBooks(discworld!.id, {});
    expect(answer?.series.name).toBe('Series SEQ-S');
    // The numeric sequences first — 1 before 2 before 10 — the unnumbered
    // last (#411).
    expect(answer?.books.map((item) => item.title)).toEqual([
      'Book SEQ-1',
      'Book SEQ-2',
      'Book SEQ-10',
      'Book SEQ-NONE',
    ]);
    // Every book carries the sequence it holds in the series — the page
    // shows "Book 2", which the store sorted by but never answered
    // (#411 review).
    for (const listed of answer?.books ?? []) {
      const token = listed.title.replace('Book ', '');
      const expected =
        token === 'SEQ-NONE' ? null : token === 'SEQ-10' ? '10' : token === 'SEQ-2' ? '2' : '1';
      expect(listed.series).toContainEqual({
        id: discworld!.id,
        name: 'Series SEQ-S',
        sequence: expected,
      });
    }
  });

  it('keeps names without a book out of the three lists, their totals and their search', async () => {
    // The review's own scenario: an edit changed the book's author from
    // "Solo Old" to "Solo New" — both rows stay, and the lists, their
    // totals and their search must answer only the one the library holds.
    const oldAuthor = await author('HB-OLD');
    const newAuthor = await author('HB-NEW');
    const oldReader = await narrator('HB-OLD');
    const newReader = await narrator('HB-NEW');
    const oldSeries = await series('HB-OLD');
    const newSeries = await series('HB-NEW');
    const neverBooked = await author('HB-NEVER');
    const theBook = await book('HB-T');
    await linkAuthor(theBook.id, oldAuthor!.id, 1);
    await linkNarrator(theBook.id, oldReader!.id, 1);
    await linkSeries(theBook.id, oldSeries!.id, '1');

    // The edit: the book moves to the new names, and the old rows stay
    // behind — nothing removes them.
    await database.db
      .delete(audiobookBookAuthors)
      .where(eq(audiobookBookAuthors.bookId, theBook.id));
    await database.db
      .delete(audiobookBookNarrators)
      .where(eq(audiobookBookNarrators.bookId, theBook.id));
    await database.db
      .delete(audiobookBookSeries)
      .where(eq(audiobookBookSeries.bookId, theBook.id));
    await linkAuthor(theBook.id, newAuthor!.id, 1);
    await linkNarrator(theBook.id, newReader!.id, 1);
    await linkSeries(theBook.id, newSeries!.id, '1');

    // "Author HB-NEVER" never had a book: it is out too — the rule is the
    // link, not the history.
    const authors = await store.getAuthors({ q: 'HB-' });
    expect(authors.map((item) => item.name)).toEqual(['Author HB-NEW']);
    expect(authors.map((item) => item.id)).not.toContain(neverBooked!.id);
    expect(await store.getAuthorCount('HB-')).toBe(1);
    // The search answers the name no longer in the library with nothing.
    expect(await store.getAuthors({ q: 'Author HB-OLD' })).toEqual([]);
    expect(await store.getAuthorCount('Author HB-OLD')).toBe(0);

    const narrators = await store.getNarrators({ q: 'HB-' });
    expect(narrators.map((item) => item.name)).toEqual(['Reader HB-NEW']);
    expect(await store.getNarratorCount('HB-')).toBe(1);
    expect(await store.getNarrators({ q: 'Reader HB-OLD' })).toEqual([]);

    const seriesList = await store.getSeries({ q: 'HB-' });
    expect(seriesList.map((item) => item.name)).toEqual(['Series HB-NEW']);
    expect(await store.getSeriesCount('HB-')).toBe(1);
    expect(await store.getSeries({ q: 'Series HB-OLD' })).toEqual([]);

    // The detail still answers a name the library no longer holds — the
    // review asked for the lists, their totals and the search, and the row
    // is still a row: its books page answers empty.
    const detail = await store.getAuthorWithBooks(oldAuthor!.id, {});
    expect(detail?.author.name).toBe('Author HB-OLD');
    expect(detail?.books).toEqual([]);
    expect(detail?.total).toBe(0);
  });

  it('answers missingFiles=false with the books that have their files (#411 review)', async () => {
    const folder = await root('MF');
    const present = await book('MF-PRESENT');
    await audioFile(present!.id, folder!.id, 'MF-PRESENT');
    const gone = await book('MF-GONE');
    await audioFile(gone!.id, folder!.id, 'MF-GONE', { gone: true });
    // The third book has no file rows at all.
    await book('MF-NONE');

    // The filters did nothing before: all three answered for false. Now
    // false answers the books that have their files, and a gone file is no
    // file (#639's rule the has-file check carries).
    const hasFiles = await store.getBooks({ q: 'MF-', missingFiles: false });
    expect(hasFiles.map((item) => item.title)).toEqual(['Book MF-PRESENT']);
    const missing = await store.getBooks({ q: 'MF-', missingFiles: true });
    expect(missing.map((item) => item.title).sort()).toEqual(['Book MF-GONE', 'Book MF-NONE']);
    const every = await store.getBooks({ q: 'MF-' });
    expect(every).toHaveLength(3);
  });

  it('answers missingMetadata=false with the books something established (#411 review)', async () => {
    const established = await book('MM-EST', { asin: 'B0MM00001' });
    const nothing = await book('MM-NOTH');

    const withDetails = await store.getBooks({ q: 'MM-', missingMetadata: false });
    expect(withDetails.map((item) => item.title)).toEqual(['Book MM-EST']);
    const without = await store.getBooks({ q: 'MM-', missingMetadata: true });
    expect(without.map((item) => item.title)).toEqual(['Book MM-NOTH']);
    const every = await store.getBooks({ q: 'MM-' });
    expect(every).toHaveLength(2);
    expect(established.id).toBeDefined();
    expect(nothing.id).toBeDefined();
  });

  it('answers every decade /filters can return — 1890 for a book from 1899, and 0 for a year-0001 book (#411 review)', async () => {
    const old = await book('DEC-1899', { publishDate: '1899-01-01' });
    const ancient = await book('DEC-0001', { publishDate: '0001-01-01' });

    const values = await store.getFilterValues();
    // The review's own case: /filters offered 1890 and /books refused it.
    expect(values.decades).toContain(1890);
    // A folder can name year 0001 (#405 review refuses only 0000), and its
    // decade — 0 — is one make_date refuses to build; the filter answers it.
    expect(values.decades).toContain(0);

    const from1890 = await store.getBooks({ q: 'DEC-', decade: 1890 });
    expect(from1890.map((item) => item.title)).toEqual(['Book DEC-1899']);
    const from0 = await store.getBooks({ q: 'DEC-', decade: 0 });
    expect(from0.map((item) => item.title)).toEqual(['Book DEC-0001']);
    expect(old.id).toBeDefined();
    expect(ancient.id).toBeDefined();
  });

  it('leaves gone files out of the size sort (#411 review)', async () => {
    const folder = await root('SF');
    const present = await book('SF-PRESENT');
    await audioFile(present!.id, folder!.id, 'SF-PRESENT', { size: 100 });
    const gone = await book('SF-GONE');
    await audioFile(gone!.id, folder!.id, 'SF-GONE', { gone: true, size: 100_000 });

    // The gone file is larger, but it is no file (#639): the book that has
    // nothing on disk sorts after the one that does, in every direction.
    const descending = await store.getBooks({ q: 'SF-', sort: 'size.desc' });
    expect(descending.map((item) => item.title)).toEqual(['Book SF-PRESENT', 'Book SF-GONE']);
    const ascending = await store.getBooks({ q: 'SF-', sort: 'size.asc' });
    expect(ascending.map((item) => item.title)).toEqual(['Book SF-PRESENT', 'Book SF-GONE']);
  });

  it('skips "The", "A" and "An" in the title sort (#411 review)', async () => {
    await book('ART-1', { title: 'Aardvark ARTX' });
    await book('ART-2', { title: 'An Apple ARTX' });
    await book('ART-3', { title: 'The Zoo ARTX' });

    const sorted = await store.getBooks({ q: 'ARTX', sort: 'title.asc', ignoreArticles: true });
    // "An Apple" sorts under "Apple" — "An" was missing from the rule —
    // "Aardvark" keeps its name (the article must stand alone), and
    // "The Zoo" under "Zoo".
    expect(sorted.map((item) => item.title)).toEqual([
      'Aardvark ARTX',
      'An Apple ARTX',
      'The Zoo ARTX',
    ]);
  });

  it('answers the cover address and its source for books and authors (#826 review)', async () => {
    const theBook = await book('CV-T');
    const theAuthor = await author('CV-A');
    // The list rule keeps an author out without a book (#411) — and the
    // address is the author's all the same.
    await linkAuthor(theBook.id, theAuthor.id, 1);
    // The artwork rows as the cover routes and the job write them: a book's
    // cover set by hand, an author's image from the provider (#410).
    await database.db.insert(artwork).values({
      kind: 'audiobook',
      titleId: theBook.id,
      type: 'cover',
      source: 'manual',
      sourceKey: 'upload',
      version: 'cv1',
      checkedAt: new Date('2026-12-31T12:00:00Z'),
    });
    await database.db.insert(artwork).values({
      kind: 'audiobookAuthor',
      titleId: theAuthor.id,
      type: 'cover',
      source: 'provider',
      sourceKey: 'audnexus',
      version: 'cv2',
      checkedAt: new Date('2026-12-31T12:00:00Z'),
    });

    // The lists answer the address; the details answer the address and, with
    // it, where the cover is from, so #414 can offer "Remove" for a manual
    // one. The SQL is the point: the version and source come from the artwork
    // table's own columns, joined to these tables.
    const [listed] = await store.getBooks({ q: 'Book CV-T' });
    expect(listed?.coverUrl).toBe(`/api/v1/artwork/audiobook/${theBook.id}/cover?width=600&v=cv1`);
    const detail = await store.getBook(theBook.id);
    expect(detail?.coverUrl).toBe(`/api/v1/artwork/audiobook/${theBook.id}/cover?width=600&v=cv1`);
    expect(detail?.coverSource).toBe('manual');
    const [listedAuthor] = await store.getAuthors({ q: 'Author CV-A' });
    expect(listedAuthor?.coverUrl).toBe(
      `/api/v1/artwork/audiobookAuthor/${theAuthor.id}/cover?width=600&v=cv2`,
    );
    const authorDetail = await store.getAuthorWithBooks(theAuthor.id, {});
    expect(authorDetail?.author.coverUrl).toBe(
      `/api/v1/artwork/audiobookAuthor/${theAuthor.id}/cover?width=600&v=cv2`,
    );
    expect(authorDetail?.coverSource).toBe('provider');
  });
});