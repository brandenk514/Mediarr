/**
 * Identifying book files (issue #643) against Postgres and a stand-in for
 * OpenLibrary that only knows the books its catalog names. Half of the rules
 * are in SQL — the edition row a file owns, the fill-never-wipe ISBN and key
 * backfills, a media server's row adopted by path — so this needs
 * TEST_DATABASE_URL, as in CI.
 *
 * The file reader is a stand-in too: reading EPUB and PDF bytes is
 * book-reader's job, covered with its own fake access (book-reader.test.ts),
 * and the containers' limits — a zip bomb, a damaged EPUB, a PDF with a
 * useless title — are reading/zip.ts and reading/pdf.ts's, covered there too.
 * This file feeds the rules what a reader would have found and exercises the
 * store's SQL and the matching, where the issue's acceptance points live: a
 * bad file recorded with a reason while the scan goes on, two formats of one
 * book becoming one book with two editions, and a library synced from a media
 * server ending with the same books and no duplicates.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import {
  BooksMetadataError,
  createBookIdentifyStore,
  identifyBookFile,
  type BookFileDetails,
  type BooksMetadataProvider,
} from '@mediarr/module-books';
import {
  foldTitle,
  type BookAuthorMetadata,
  type BookEditionMetadata,
  type BookMetadataSearchHit,
  type BookWorkMetadata,
} from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import type { BookReadResult, ReadBook } from './book-reader.js';
import { runLibraryIdentify } from './job.js';
import { createLibraryIdentifyStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

const { bookAuthors, bookBooks, bookEditions, libraryFiles, rootFolders } = schema;

/**
 * The books the stand-in OpenLibrary knows (#643's ISBN lookup and search).
 * One work carries two editions — a reprint with its own ISBN and key — so a
 * second file of the same work adopts the work's book instead of colliding on
 * the unique work key.
 */
interface CatalogEdition {
  editionKey: string;
  title: string;
  workKey: string;
  isbn13: string | null;
  isbn10: string | null;
  authorKey: string;
  authorName: string;
  publishDate: string | null;
}

const CATALOG: readonly CatalogEdition[] = [
  {
    editionKey: 'OL11111M',
    title: 'Dune',
    workKey: 'OL11111W',
    isbn13: '9780441013593',
    isbn10: '0441013597',
    authorKey: 'OL22222A',
    authorName: 'Frank Herbert',
    publishDate: '1965',
  },
  {
    editionKey: 'OL55555M',
    title: 'Dune',
    workKey: 'OL11111W',
    isbn13: '9780441172719',
    isbn10: '0441172714',
    authorKey: 'OL22222A',
    authorName: 'Frank Herbert',
    publishDate: '2004',
  },
  {
    editionKey: 'OL33333M',
    title: 'Neuromancer',
    workKey: 'OL33333W',
    isbn13: '9780441569564',
    isbn10: '0441569565',
    authorKey: 'OL44444A',
    authorName: 'William Gibson',
    publishDate: '1984',
  },
];

function editionByIsbn(isbn: string): CatalogEdition | undefined {
  return CATALOG.find((row) => row.isbn13 === isbn || row.isbn10 === isbn);
}

function toEditionMetadata(row: CatalogEdition): BookEditionMetadata {
  return {
    editionKey: row.editionKey,
    title: row.title,
    publishDate: row.publishDate,
    publishers: [],
    isbn10: row.isbn10 === null ? [] : [row.isbn10],
    isbn13: row.isbn13 === null ? [] : [row.isbn13],
    coverImageUrl: null,
    workKey: row.workKey,
    authors: [{ authorKey: row.authorKey }],
  };
}

/**
 * The stand-in OpenLibrary (#643): the catalog's books, answered the way the
 * real client answers — a miss is `not_found`, which the rules read as "no
 * answer, go on". Search parses the title and author qualifiers the rules
 * build and returns the catalog's works under them, folded the same way the
 * clear-match rule folds, so a match here is a match there. The lookups the
 * identification never calls are present but empty, as the interface asks.
 */
function openlibrary(): BooksMetadataProvider {
  return {
    async searchBooks(query): Promise<BookMetadataSearchHit[]> {
      const title = /title:"([^"]*)"/.exec(query)?.[1] ?? '';
      const author = /author:"([^"]*)"/.exec(query)?.[1] ?? '';
      if (title === '' || author === '') {
        return [];
      }
      const foldedTitle = foldTitle(title);
      const foldedAuthor = foldTitle(author);
      const seen = new Set<string>();
      const hits: BookMetadataSearchHit[] = [];
      for (const row of CATALOG) {
        if (
          seen.has(row.workKey) ||
          foldTitle(row.title) !== foldedTitle ||
          foldTitle(row.authorName) !== foldedAuthor
        ) {
          continue;
        }
        seen.add(row.workKey);
        hits.push({
          workKey: row.workKey,
          editionKey: null,
          title: row.title,
          authorNames: [row.authorName],
          firstPublishYear: Number(row.publishDate?.slice(0, 4)) || null,
          coverImageUrl: null,
        });
      }
      return hits;
    },
    async getAuthor(authorKey): Promise<BookAuthorMetadata | null> {
      const row = CATALOG.find((entry) => entry.authorKey === authorKey);
      if (row === undefined) {
        throw new BooksMetadataError('not_found');
      }
      return {
        authorKey: row.authorKey,
        name: row.authorName,
        personalName: null,
        alternateNames: [],
        birthDate: null,
        deathDate: null,
        works: [],
      };
    },
    async getWork(workKey): Promise<BookWorkMetadata | null> {
      // The created book's year is the work's first-publish year, never the
      // edition's (#643 review) — the work answers for its first edition.
      const row = CATALOG.find((entry) => entry.workKey === workKey);
      if (row === undefined) {
        return null;
      }
      return {
        workKey: row.workKey,
        title: row.title,
        firstPublishYear: Number(row.publishDate?.slice(0, 4)) || null,
        firstPublishDate: row.publishDate,
        coverImageUrl: null,
        authors: [{ authorKey: row.authorKey }],
      };
    },
    async getWorkEditions(): Promise<BookEditionMetadata[]> {
      return [];
    },
    async getEdition(editionKey): Promise<BookEditionMetadata | null> {
      const row = CATALOG.find((entry) => entry.editionKey === editionKey);
      return row === undefined ? null : toEditionMetadata(row);
    },
    async getEditionByIsbn(isbn): Promise<BookEditionMetadata | null> {
      const row = editionByIsbn(isbn);
      if (row === undefined) {
        throw new BooksMetadataError('not_found');
      }
      return toEditionMetadata(row);
    },
  };
}

function details(facts: Partial<BookFileDetails> = {}): BookFileDetails {
  return {
    title: null,
    authors: [],
    isbn10: null,
    isbn13: null,
    language: null,
    series: null,
    publisher: null,
    year: null,
    source: 'opf',
    ...facts,
  };
}

/** One file's reader answer: no sidecar, the given details and status. */
function read(file: BookFileDetails | null, fileStatus: 'ok' | 'unreadable' = 'ok'): BookReadResult {
  return { sidecar: null, file, fileStatus };
}

describe.skipIf(databaseUrl === undefined)('identifying book files (#643)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let rootFolderId: string;
  const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Pick<Logger, 'info' | 'warn'>;

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
  }, 60_000);
  afterAll(() => database?.close());
  beforeEach(async () => {
    const { db } = database;
    await db.delete(bookEditions);
    await db.delete(bookBooks);
    await db.delete(bookAuthors);
    await db.delete(libraryFiles);
    await db.delete(rootFolders);
    const [row] = await db
      .insert(rootFolders)
      .values({ moduleId: 'books', path: '/media/books' })
      .returning();
    rootFolderId = row!.id;
  });

  async function add(paths: string[]): Promise<void> {
    await database.db.insert(libraryFiles).values(
      paths.map((path) => ({
        rootFolderId,
        module: 'books' as const,
        path,
        size: 1,
        modifiedAt: new Date(),
        inode: '7',
        device: '1',
      })),
    );
  }

  async function seedAuthor(name: string): Promise<string> {
    const [row] = await database.db.insert(bookAuthors).values({ name }).returning();
    return row!.id;
  }

  async function seedBook(
    authorId: string,
    title: string,
    facts: { workKey?: string | null; year?: number | null } = {},
  ): Promise<string> {
    const [row] = await database.db
      .insert(bookBooks)
      .values({ authorId, title, workKey: facts.workKey ?? null, year: facts.year ?? null })
      .returning();
    return row!.id;
  }

  function run(reads: Map<string, BookReadResult> = new Map()) {
    const books = createBookIdentifyStore(database.db);
    const provider = openlibrary();
    const readBook: ReadBook = async (file) =>
      reads.get(file.path) ?? { sidecar: null, file: null, fileStatus: 'ok' };
    return runLibraryIdentify({
      store: createLibraryIdentifyStore(database.db),
      movieIdentify: () => Promise.reject(new Error('no movies here')),
      tvIdentify: () => Promise.reject(new Error('no tv here')),
      bookIdentify: (evidence) => identifyBookFile({ store: books, provider }, evidence),
      musicIdentify: () => Promise.reject(new Error('no music here')),
      promoteVersions: async () => 0,
      readNfo: async () => null,
      readBook,
      readMusic: async () => ({ tags: null }),
      logger,
      signal: new AbortController().signal,
    });
  }

  /**
   * What each file became: `author/book` plus the edition's identifying key —
   * its own, else its ISBN, else its book's work key — and its format; or the
   * file's reason when nothing links it.
   */
  async function result(): Promise<Record<string, string>> {
    const { db } = database;
    const files = await db.select().from(libraryFiles);
    const editions = await db.select().from(bookEditions);
    const books = await db.select().from(bookBooks);
    const authors = await db.select().from(bookAuthors);
    const bookById = new Map(books.map((book) => [book.id, book]));
    const authorById = new Map(authors.map((author) => [author.id, author]));
    const editionByFile = new Map(
      editions
        .filter((edition) => edition.libraryFileId !== null)
        .map((edition) => [edition.libraryFileId as string, edition]),
    );
    const byPath = (a: { path: string }, b: { path: string }) =>
      Buffer.compare(Buffer.from(a.path), Buffer.from(b.path));
    const out: Record<string, string> = {};
    for (const file of [...files].sort(byPath)) {
      const edition = editionByFile.get(file.id);
      out[file.path] =
        edition === undefined
          ? (file.reason ?? file.state)
          : (() => {
              const book = bookById.get(edition.bookId);
              const author = book === undefined ? undefined : authorById.get(book.authorId);
              const key = edition.editionKey ?? edition.isbn13 ?? edition.isbn10 ?? book?.workKey ?? '-';
              return `${author?.name}/${book?.title}[${key}] ${edition.format}`;
            })();
    }
    return out;
  }

  it('links a file to the tracked book its ISBN names, and creates nothing', async () => {
    const authorId = await seedAuthor('Ursula K. Le Guin');
    const bookId = await seedBook(authorId, 'The Left Hand of Darkness', { year: 1969 });
    await database.db
      .insert(bookEditions)
      .values({ bookId, isbn13: '9789999999991', format: 'epub' });
    await add(['Le Guin/The Left Hand of Darkness.epub']);
    const summary = await run(
      new Map([
        [
          'Le Guin/The Left Hand of Darkness.epub',
          read(
            details({
              title: 'The Left Hand of Darkness',
              authors: ['Ursula K. Le Guin'],
              isbn13: '9789999999991',
            }),
          ),
        ],
      ]),
    );
    expect(summary).toMatchObject({ linked: 1, created: 0 });
    expect(await result()).toEqual({
      'Le Guin/The Left Hand of Darkness.epub':
        'Ursula K. Le Guin/The Left Hand of Darkness[9789999999991] epub',
    });
    // The tracked book is the only one: no author and no book was born here.
    expect(await database.db.select().from(bookAuthors)).toHaveLength(1);
    expect(await database.db.select().from(bookBooks)).toHaveLength(1);
  });

  it('creates the book the provider knows under an ISBN', async () => {
    await add(['Herbert/Dune.epub']);
    const summary = await run(
      new Map([
        [
          'Herbert/Dune.epub',
          read(details({ title: 'Dune', authors: ['Frank Herbert'], isbn13: '9780441013593' })),
        ],
      ]),
    );
    expect(summary).toMatchObject({ linked: 1, created: 1 });
    expect(await result()).toEqual({ 'Herbert/Dune.epub': 'Frank Herbert/Dune[OL11111M] epub' });
    const [author] = await database.db.select().from(bookAuthors);
    expect(author?.name).toBe('Frank Herbert');
    // The record's author key and work key ride along, set-when-null (#219).
    expect(author?.authorKey).toBe('OL22222A');
    const [book] = await database.db.select().from(bookBooks);
    expect(book?.title).toBe('Dune');
    expect(book?.workKey).toBe('OL11111W');
    expect(book?.year).toBe(1965);
  });

  it('creates the book a clear title-and-author match names', async () => {
    await add(['Gibson/Neuromancer.epub']);
    const summary = await run(
      new Map([
        ['Gibson/Neuromancer.epub', read(details({ title: 'Neuromancer', authors: ['William Gibson'] }))],
      ]),
    );
    expect(summary).toMatchObject({ linked: 1, created: 1 });
    expect(await result()).toEqual({
      'Gibson/Neuromancer.epub': 'William Gibson/Neuromancer[OL33333W] epub',
    });
    const [book] = await database.db.select().from(bookBooks);
    expect(book?.title).toBe('Neuromancer');
    expect(book?.workKey).toBe('OL33333W');
  });

  it('prefers a Calibre sidecar over what the file itself says', async () => {
    await add(['Calibre/output.epub']);
    await run(
      new Map([
        [
          'Calibre/output.epub',
          {
            // The container's own name is noise; the curated sidecar is not.
            sidecar: details({ title: 'Dune', authors: ['Frank Herbert'] }),
            file: details({ title: 'output' }),
            fileStatus: 'ok',
          },
        ],
      ]),
    );
    expect(await result()).toEqual({ 'Calibre/output.epub': 'Frank Herbert/Dune[OL11111W] epub' });
    const [book] = await database.db.select().from(bookBooks);
    expect(book?.title).toBe('Dune');
  });

  it('makes two formats of one book one book with two editions', async () => {
    await add(['Herbert/Dune.epub', 'Herbert/Dune.pdf']);
    const sameBook = details({ title: 'Dune', authors: ['Frank Herbert'] });
    const summary = await run(
      new Map([
        ['Herbert/Dune.epub', read(sameBook)],
        ['Herbert/Dune.pdf', read(sameBook)],
      ]),
    );
    expect(summary).toMatchObject({ linked: 2, created: 1 });
    expect(await result()).toEqual({
      'Herbert/Dune.epub': 'Frank Herbert/Dune[OL11111W] epub',
      'Herbert/Dune.pdf': 'Frank Herbert/Dune[OL11111W] pdf',
    });
    // One author, one book, and an edition for each file — never a second book.
    expect(await database.db.select().from(bookAuthors)).toHaveLength(1);
    expect(await database.db.select().from(bookBooks)).toHaveLength(1);
    expect(await database.db.select().from(bookEditions)).toHaveLength(2);
  });

  it('records a damaged file with its reason and the scan goes on', async () => {
    await add(['Shelf/Corrupt.epub', 'Shelf/Healthy.epub']);
    const summary = await run(
      new Map([
        // A container the reader could not parse, and no sidecar to speak.
        ['Shelf/Corrupt.epub', read(null, 'unreadable')],
        [
          'Shelf/Healthy.epub',
          read(details({ title: 'Dune', authors: ['Frank Herbert'] })),
        ],
      ]),
    );
    expect(summary).toMatchObject({ unidentified: 1, linked: 1 });
    expect(await result()).toEqual({
      'Shelf/Corrupt.epub': 'unreadable_file',
      'Shelf/Healthy.epub': 'Frank Herbert/Dune[OL11111W] epub',
    });
    const [corrupt] = await database.db
      .select()
      .from(libraryFiles)
      .where(eq(libraryFiles.path, 'Shelf/Corrupt.epub'));
    expect(corrupt?.state).toBe('unidentified');
    expect(corrupt?.reason).toBe('unreadable_file');
  });

  it('adopts a media server’s row by path, without a duplicate, on every run', async () => {
    const authorId = await seedAuthor('Frank Herbert');
    const bookId = await seedBook(authorId, 'Dune', { year: 1965 });
    // What a Jellyfin sync leaves: a row named by the absolute path, no file
    // link, no ISBN — the scanner's job is to link the file, not to re-found
    // the book.
    await database.db.insert(bookEditions).values({
      bookId,
      filePath: '/media/books/Herbert/Dune.epub',
      format: 'epub',
      libraryFileId: null,
    });
    await add(['Herbert/Dune.epub']);
    const reads = new Map([
      ['Herbert/Dune.epub', read(details({ title: 'Dune', authors: ['Frank Herbert'] }))],
    ]);
    const first = await run(reads);
    expect(first).toMatchObject({ linked: 1, created: 0 });
    const [file] = await database.db.select().from(libraryFiles);
    const editions = await database.db.select().from(bookEditions);
    expect(editions).toHaveLength(1);
    expect(editions[0]?.libraryFileId).toBe(file?.id);
    // The sync's book and author stand; no second row of either was made.
    expect(await database.db.select().from(bookAuthors)).toHaveLength(1);
    expect(await database.db.select().from(bookBooks)).toHaveLength(1);

    // A second run finds the file already identified and changes nothing.
    const second = await run(reads);
    expect(second).toMatchObject({ processed: 0, linked: 0, created: 0 });
    expect(await database.db.select().from(bookAuthors)).toHaveLength(1);
    expect(await database.db.select().from(bookBooks)).toHaveLength(1);
    expect(await database.db.select().from(bookEditions)).toHaveLength(1);
  });

  it('reports no_clear_match for a book nothing knows', async () => {
    await add(['Nobody/Nonexistent.epub']);
    const summary = await run(
      new Map([
        [
          'Nobody/Nonexistent.epub',
          read(details({ title: 'Nonexistent Book', authors: ['Nobody'] })),
        ],
      ]),
    );
    expect(summary).toMatchObject({ unidentified: 1, linked: 0 });
    expect(await result()).toEqual({ 'Nobody/Nonexistent.epub': 'no_clear_match' });
  });
});