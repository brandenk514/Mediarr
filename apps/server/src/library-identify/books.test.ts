/**
 * Identifying book files (issue #643) against Postgres and a stand-in for
 * OpenLibrary that only knows the books its catalog names. Half of the rules
 * are in SQL — the edition row a file owns, the fill-never-wipe ISBN and key
 * backfills, a row of an older library adopted by path — so this needs
 * TEST_DATABASE_URL, as in CI.
 *
 * The file reader is a stand-in by default: reading EPUB and PDF bytes is
 * book-reader's job, covered with its own fake access (book-reader.test.ts),
 * and the containers' limits — a zip bomb, a damaged EPUB, a PDF with a
 * useless title — are reading/zip.ts and reading/pdf.ts's, covered there too.
 * These tests feed the rules what a reader would have found and exercise the
 * store's SQL and the matching, where the issue's acceptance points live: a
 * bad file recorded with a reason while the scan goes on, two formats of one
 * book becoming one book with two editions, and a library synced from a media
 * server ending with the same books and no duplicates.
 *
 * The last section runs the real thing (#707 follow-up, per #621's "run it
 * for real" rule): the real reader over files written to a temp folder and
 * the real store's stem check over real rows — a test with files on disk for
 * each of the review's points 1 to 4.
 */
/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import {
  BooksMetadataError,
  createBookIdentifyStore,
  identifyBookFile,
  MAX_PDF_SCAN_WINDOW_BYTES,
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
import { createBookReader, type BookReadResult, type ReadBook } from './book-reader.js';
import { runLibraryIdentify } from './job.js';
import { createLibraryIdentifyStore } from './store.js';
import { buildEpub, diskAccess, enc, packageOpf, sidecarOpf } from './test-book-files.js';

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
  // The three names #713 review, point 1 named: an accent, a curly
  // apostrophe and a hyphen the files spell without — the provider's data
  // carries the real spellings.
  {
    editionKey: 'OL66666M',
    title: 'One Hundred Years of Solitude',
    workKey: 'OL66666W',
    isbn13: null,
    isbn10: null,
    authorKey: 'OL66666A',
    authorName: 'Gabriel García Márquez',
    publishDate: '1967',
  },
  {
    editionKey: 'OL77777M',
    title: 'The Things They Carried',
    workKey: 'OL77777W',
    isbn13: null,
    isbn10: null,
    authorKey: 'OL77777A',
    authorName: 'Tim O’Brien',
    publishDate: '1990',
  },
  {
    editionKey: 'OL88888M',
    title: 'Nausea',
    workKey: 'OL88888W',
    isbn13: null,
    isbn10: null,
    authorKey: 'OL88888A',
    authorName: 'Jean-Paul Sartre',
    publishDate: '1964',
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
 * build and returns the catalog's works under them, both folds the title
 * fold. The author is read as a phrase, the way the real index reads a
 * quoted one (#713 review, point 2): "Frank Herbert" matches "Frank
 * Herbert", and "Herbert, Frank" matches nothing — the rules turn the
 * claim around before they search, and this stand-in holds them to it. The
 * lookups the identification never calls are present but empty, as the
 * interface asks.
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

  /**
   * One full run. The reads default to the stand-in reader — the rules'
   * answers, which is what most of these tests pin; `reader` swaps in the
   * real one over real files (#707 follow-up's on-disk tests), and
   * `provider` swaps the stand-in OpenLibrary for a variant (#707 point
   * 3's outage).
   */
  function run(
    reads: Map<string, BookReadResult> = new Map(),
    reader: ReadBook | null = null,
    provider: BooksMetadataProvider = openlibrary(),
  ) {
    const books = createBookIdentifyStore(database.db);
    const readBook: ReadBook =
      reader ??
      (async (file) => reads.get(file.path) ?? { sidecar: null, file: null, fileStatus: 'ok' });
    return runLibraryIdentify({
      store: createLibraryIdentifyStore(database.db),
      movieIdentify: () => Promise.reject(new Error('no movies here')),
      tvIdentify: () => Promise.reject(new Error('no tv here')),
      bookIdentify: (evidence) => identifyBookFile({ store: books, provider }, evidence),
      musicIdentify: () => Promise.reject(new Error('no music here')),
      promoteVersions: async () => 0,
      onModuleDone: async () => {},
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

  it('adopts a row of an older library by path, without a duplicate, on every run', async () => {
    const authorId = await seedAuthor('Frank Herbert');
    const bookId = await seedBook(authorId, 'Dune', { year: 1965 });
    // What an older library leaves: a row named by the absolute path, no file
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

  describe('real files on disk (#707 follow-up)', () => {
    // The review's ask (#707 second review): a test with files on disk for
    // each of its points 1 to 4 — the real reader over real files, the real
    // store's stem check over real rows, the real rules over all of it
    // (#621's "run it for real": the files on disk are the files the
    // review named). The review of #713 names files of its own: the three
    // author spellings, a small linearized PDF, and the Kobo stem.

    /** A PDF the authoring tool misnamed — the title and author that name nothing (#643 review). */
    const PDF_TOOL_NAMES =
      '%PDF-1.4\n1 0 obj\n<< /Title (dune_final) /Author (Administrator) >>\nendobj\n' +
      'trailer\n<< /Size 2 /Info 1 0 R >>\nstartxref\n0\n%%EOF\n';

    /**
     * A PDF saved for fast web view (#707 second review, point 4): the
     * /Info-naming trailer sits at the file's START, and the file is
     * beyond one scan window — the tail window holds a cross-reference
     * that names no /Info, and only the head window answers for the title.
     */
    function linearizedPdf(title: string, author: string): Uint8Array {
      const head =
        `%PDF-1.4\n1 0 obj\n<< /Title (${title}) /Author (${author}) >>\nendobj\n` +
        'trailer\n<< /Size 2 /Info 1 0 R >>\n';
      const tail = 'xref\ntrailer\n<< /Size 2 >>\nstartxref\n0\n%%EOF\n';
      const total = MAX_PDF_SCAN_WINDOW_BYTES + 65_536;
      const bytes = new Uint8Array(total);
      const headBytes = enc(head);
      const tailBytes = enc(tail);
      bytes.set(headBytes, 0);
      // Padding that carries no keyword: the windows' scans find nothing in it.
      bytes.fill(0x20, headBytes.byteLength, total - tailBytes.byteLength);
      bytes.set(tailBytes, total - tailBytes.byteLength);
      return bytes;
    }

    /**
     * A linearized PDF within one scan window (#713 review, point 3): the
     * file-end trailer names no /Info and the one at the file's start
     * does — and a file this small is the same text in both windows, so
     * the walk back to the trailer that names /Info is what answers.
     */
    function smallLinearizedPdf(title: string, author: string): Uint8Array {
      return enc(
        `%PDF-1.4\n1 0 obj\n<< /Title (${title}) /Author (${author}) >>\nendobj\n` +
          'trailer\n<< /Size 2 /Info 1 0 R >>\nstartxref\n0\n%%EOF\n' +
          'xref\ntrailer\n<< /Size 2 >>\nstartxref\n0\n%%EOF\n',
      );
    }

    /** The stand-in that goes down after its first search — the outage (#707 point 3). */
    function outageAfterFirstSearch(provider: BooksMetadataProvider): BooksMetadataProvider {
      let searches = 0;
      return {
        ...provider,
        async searchBooks(query) {
          searches += 1;
          if (searches > 1) {
            throw new BooksMetadataError('unreachable');
          }
          return provider.searchBooks(query);
        },
      };
    }

    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'mediarr-books-disk-'));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    /** The real reader: real files through the real access shape, the real store's stem check. */
    function diskReader(): ReadBook {
      return createBookReader({
        access: diskAccess(dir, '/media/books'),
        logger,
        store: createLibraryIdentifyStore(database.db),
      });
    }

    it('makes several formats of one book one book, the metadata.opf speaking (#707 point 1)', async () => {
      // #707 second review, point 1: Calibre keeps every format of a book
      // in one folder — Dune.epub beside Dune.mobi is one book, and the
      // shared metadata.opf speaks for it. The store's stem check answers
      // "one book" over the real rows (store.test.ts); the real reader
      // reads the sidecar over real files; both formats land on one book.
      await mkdir(path.join(dir, 'Herbert'), { recursive: true });
      await writeFile(
        path.join(dir, 'Herbert', 'Dune.epub'),
        buildEpub(packageOpf('Dune', 'Frank Herbert', '978-0441013593')),
      );
      await writeFile(path.join(dir, 'Herbert', 'Dune.mobi'), enc('MOBI'));
      await writeFile(
        path.join(dir, 'Herbert', 'metadata.opf'),
        enc(sidecarOpf('Dune', 'Frank Herbert')),
      );
      await add(['Herbert/Dune.epub', 'Herbert/Dune.mobi']);
      const summary = await run(new Map(), diskReader());
      expect(summary).toMatchObject({ linked: 2, created: 1 });
      expect(await result()).toEqual({
        'Herbert/Dune.epub': 'Frank Herbert/Dune[OL11111M] epub',
        'Herbert/Dune.mobi': 'Frank Herbert/Dune[OL11111W] mobi',
      });
      // One author, one book — the two formats are two editions of it.
      expect(await database.db.select().from(bookAuthors)).toHaveLength(1);
      expect(await database.db.select().from(bookBooks)).toHaveLength(1);
      expect(await database.db.select().from(bookEditions)).toHaveLength(2);
    });

    it('matches an author the package document spells "Last, First" (#707 point 2)', async () => {
      // #707 second review, point 2: an EPUB whose package document reads
      // dc:creator "Herbert, Frank" matched nothing without an ISBN — the
      // fold that reads the comma is foldAuthorName, and a title fold
      // reads the two names apart. The library tracks the author already;
      // the claim reaches him through the search's fold, and the book is
      // born under the tracked name — no second author.
      const authorId = await seedAuthor('Frank Herbert');
      await mkdir(path.join(dir, 'Herbert'), { recursive: true });
      await writeFile(
        path.join(dir, 'Herbert', 'Dune.epub'),
        buildEpub(packageOpf('Dune', 'Herbert, Frank')),
      );
      await add(['Herbert/Dune.epub']);
      const summary = await run(new Map(), diskReader());
      expect(summary).toMatchObject({ linked: 1, created: 1 });
      expect(await result()).toEqual({ 'Herbert/Dune.epub': 'Frank Herbert/Dune[OL11111W] epub' });
      expect(await database.db.select().from(bookAuthors)).toHaveLength(1);
      const [book] = await database.db.select().from(bookBooks);
      expect(book?.authorId).toBe(authorId);
      expect(book?.workKey).toBe('OL11111W');
    });

    it('waits instead of settling when the path retry meets an outage (#707 point 3)', async () => {
      // #707 second review, point 3: a short OpenLibrary outage during the
      // path retry used to settle the file as no_clear_match for good —
      // later runs never look at it again — while the path's turn was only
      // cut short by an outage. The retry that waits waits the file: it
      // keeps its state, and the next run gives the path its turn.
      await mkdir(path.join(dir, 'Frank Herbert', 'Dune (1965)'), { recursive: true });
      await writeFile(
        path.join(dir, 'Frank Herbert', 'Dune (1965)', 'dune_final.pdf'),
        enc(PDF_TOOL_NAMES),
      );
      await add(['Frank Herbert/Dune (1965)/dune_final.pdf']);
      const summary = await run(new Map(), diskReader(), outageAfterFirstSearch(openlibrary()));
      expect(summary).toMatchObject({ waiting: 1, linked: 0, created: 0 });
      const [file] = await database.db.select().from(libraryFiles);
      expect(file?.state).toBe('new');
      expect(file?.reason).toBeNull();
    });

    it('reads a linearized PDF whose /Info trailer sits at the start (#707 point 4)', async () => {
      // #707 second review, point 4: saved for fast web view, a linearized
      // PDF carries its /Info-naming trailer at the file's START. Beyond
      // one scan window, the tail window's cross-reference names no /Info —
      // the head window's gets the turn, and the book is found through the
      // title the file really carries, not the path's name (which names
      // nothing here: the file sits at the root folder's top).
      await writeFile(path.join(dir, 'Dune.pdf'), linearizedPdf('Dune', 'Frank Herbert'));
      await add(['Dune.pdf']);
      const summary = await run(new Map(), diskReader());
      expect(summary).toMatchObject({ linked: 1, created: 1 });
      expect(await result()).toEqual({ 'Dune.pdf': 'Frank Herbert/Dune[OL11111W] pdf' });
    });

    it('matches authors whose accents, apostrophes and hyphens differ (#713 review, point 1)', async () => {
      // #713 review: the fold that reads the comma stopped even out what
      // the title fold did — an EPUB naming "Gabriel Garcia Marquez"
      // matched nothing against "Gabriel García Márquez", and the same for
      // a straight apostrophe and a spaced hyphen. The fold is the
      // placement turn-around and then the title fold; the search asks for
      // the turned-around name; the book is born under the provider's own
      // spelling.
      const files: Array<[string, string, string]> = [
        [
          'Garcia Marquez/One Hundred Years of Solitude.epub',
          'One Hundred Years of Solitude',
          'Gabriel Garcia Marquez',
        ],
        ['O\'Brien/The Things They Carried.epub', 'The Things They Carried', "Tim O'Brien"],
        ['Sartre/Nausea.epub', 'Nausea', 'Jean Paul Sartre'],
      ];
      for (const [filePath, title, creator] of files) {
        await mkdir(path.join(dir, filePath.slice(0, filePath.lastIndexOf('/'))), {
          recursive: true,
        });
        await writeFile(path.join(dir, filePath), buildEpub(packageOpf(title, creator)));
      }
      await add(files.map(([filePath]) => filePath));
      const summary = await run(new Map(), diskReader());
      expect(summary).toMatchObject({ linked: 3, created: 3 });
      expect(await result()).toEqual({
        "O'Brien/The Things They Carried.epub":
          'Tim O’Brien/The Things They Carried[OL77777W] epub',
        'Garcia Marquez/One Hundred Years of Solitude.epub':
          'Gabriel García Márquez/One Hundred Years of Solitude[OL66666W] epub',
        'Sartre/Nausea.epub': 'Jean-Paul Sartre/Nausea[OL88888W] epub',
      });
      // The providers' spellings are the rows' names — not the files'.
      const authors = await database.db.select().from(bookAuthors);
      expect(authors.map((author) => author.name).sort()).toEqual(
        ['Gabriel García Márquez', 'Tim O’Brien', 'Jean-Paul Sartre'].sort(),
      );
    });

    it('reads a small linearized PDF whose file-end trailer names no /Info (#713 review, point 3)', async () => {
      // #713 review: in a 2 KB linearized PDF the title was still missed —
      // both windows hold the whole file, so the single-trailer read found
      // the file-end trailer twice, and it names no /Info. The walk back
      // to the trailer that does name it is what answers, and the book is
      // found through the file's own title.
      await writeFile(path.join(dir, 'Dune.pdf'), smallLinearizedPdf('Dune', 'Frank Herbert'));
      await add(['Dune.pdf']);
      const summary = await run(new Map(), diskReader());
      expect(summary).toMatchObject({ linked: 1, created: 1 });
      expect(await result()).toEqual({ 'Dune.pdf': 'Frank Herbert/Dune[OL11111W] pdf' });
    });

    it('treats a Kobo .kepub.epub as the book beside it (#713 review, smaller point)', async () => {
      // #713 review: "Dune.epub" and "Dune.kepub.epub" counted as two
      // books, so the shared metadata.opf was skipped for both. The Kobo
      // marker comes off with the extension: the folder holds one book,
      // and the sidecar speaks for it. The package documents carry the
      // authoring tool's names — without the sidecar, neither file would
      // match, which is what makes this the sidecar's test.
      await mkdir(path.join(dir, 'Herbert'), { recursive: true });
      await writeFile(
        path.join(dir, 'Herbert', 'Dune.epub'),
        buildEpub(packageOpf('output', 'Administrator')),
      );
      await writeFile(
        path.join(dir, 'Herbert', 'Dune.kepub.epub'),
        buildEpub(packageOpf('output', 'Administrator')),
      );
      await writeFile(
        path.join(dir, 'Herbert', 'metadata.opf'),
        enc(sidecarOpf('Dune', 'Frank Herbert')),
      );
      await add(['Herbert/Dune.epub', 'Herbert/Dune.kepub.epub']);
      const summary = await run(new Map(), diskReader());
      expect(summary).toMatchObject({ linked: 2, created: 1 });
      expect(await result()).toEqual({
        'Herbert/Dune.epub': 'Frank Herbert/Dune[OL11111W] epub',
        'Herbert/Dune.kepub.epub': 'Frank Herbert/Dune[OL11111W] epub',
      });
      // One author, one book — the kepub is a second edition of it.
      expect(await database.db.select().from(bookAuthors)).toHaveLength(1);
      expect(await database.db.select().from(bookBooks)).toHaveLength(1);
    });
  });
});