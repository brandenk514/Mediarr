import { describe, expect, it, vi } from 'vitest';
import {
  matchPlacedName,
  toPlacedName,
  type BookEditionMetadata,
  type BookFileQuality,
  type BookMetadataSearchHit,
  type BookWorkMetadata,
} from '@mediarr/shared';
import { BooksMetadataError, type BooksMetadataProvider } from '../metadata/types.js';
import {
  identifyBookFile,
  type BookFileDetails,
  type BookFileEvidence,
  type BookIdentifyDeps,
} from './identify.js';
import {
  foldAuthorName,
  matchAuthorByFold,
  turnPlacedName,
  type BookIdentifyStore,
} from './identify-store.js';
import type { BookEditionFileLinkWrite, BookRefByIsbn } from './store.js';

/**
 * Book file identification (M25, issue #643): the five-step order, the
 * claims merge, and the cases a person must choose (#645). The fake store
 * mirrors the real one's semantics — the placed-name fallback, the
 * set-when-null backfills, the edition-key guard, the file-link-first
 * ordering — so the rules are tested the way the database behaves.
 */

const NOW = new Date('2026-12-29T12:00:00Z');
const ROOT = '/media/books';
const DUNE_PATH = 'Frank Herbert/Dune (1965)/Dune - Frank Herbert.epub';

interface FakeAuthor {
  id: string;
  name: string;
  key: string | null;
}

interface FakeBook {
  id: string;
  authorId: string;
  title: string;
  year: number | null;
  workKey: string | null;
}

interface FakeEdition {
  id: string;
  bookId: string;
  libraryFileId: string | null;
  filePath: string | null;
  isbn10: string | null;
  isbn13: string | null;
  editionKey: string | null;
  addedAt: Date | null;
  format: string | null;
  quality: BookFileQuality | null;
}

interface FakeState {
  authors: FakeAuthor[];
  books: FakeBook[];
  editions: FakeEdition[];
  /** The edition-row writes identification made (#643). */
  links: BookEditionFileLinkWrite[];
  /** The calls the rules made, in order — the authority order is the claim. */
  calls: string[];
}

function fakeStore(
  state: Partial<FakeState> = {},
  options: { adoptFails?: boolean } = {},
): BookIdentifyStore & { state: FakeState } {
  const full: FakeState = {
    authors: [],
    books: [],
    editions: [],
    links: [],
    calls: [],
    ...state,
  };
  // Created ids never collide with the seeded ones — the tests seed rows by
  // hand and assert which row a write landed on (the movies fake's rule).
  let nextAuthor = 1;
  const createdAuthorId = (): string => {
    let id = `author-${nextAuthor}`;
    while (full.authors.some((author) => author.id === id)) {
      nextAuthor += 1;
      id = `author-${nextAuthor}`;
    }
    nextAuthor += 1;
    return id;
  };
  let nextBook = 1;
  const createdBookId = (): string => {
    let id = `book-${nextBook}`;
    while (full.books.some((book) => book.id === id)) {
      nextBook += 1;
      id = `book-${nextBook}`;
    }
    nextBook += 1;
    return id;
  };
  let nextEdition = 1;
  const createdEditionId = (): string => {
    let id = `edition-${nextEdition}`;
    while (full.editions.some((edition) => edition.id === id)) {
      nextEdition += 1;
      id = `edition-${nextEdition}`;
    }
    nextEdition += 1;
    return id;
  };

  const store: BookIdentifyStore & { state: FakeState } = {
    state: full,
    async editionsOfFile({ libraryFileId, absolutePath }) {
      full.calls.push('editionsOfFile');
      const matches = full.editions
        .filter(
          (edition) =>
            edition.libraryFileId === libraryFileId ||
            (edition.libraryFileId === null && edition.filePath === absolutePath),
        )
        .sort(
          (a, b) =>
            // A file-linked row first — it is the file's own answer.
            (a.libraryFileId === null ? 1 : 0) - (b.libraryFileId === null ? 1 : 0) ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
        .slice(0, 2);
      return matches.map((edition) => ({
        id: edition.id,
        bookId: edition.bookId,
        libraryFileId: edition.libraryFileId,
        filePath: edition.filePath,
      }));
    },
    async adoptEditionFile(write) {
      full.calls.push(`adoptEditionFile:${write.editionId}`);
      if (options.adoptFails === true) {
        return false;
      }
      const edition = full.editions.find((row) => row.id === write.editionId);
      if (edition === undefined || edition.libraryFileId !== null) {
        return false;
      }
      edition.libraryFileId = write.libraryFileId;
      edition.isbn10 ??= write.isbn10;
      edition.isbn13 ??= write.isbn13;
      if (
        write.editionKey !== null &&
        !full.editions.some(
          (row) => row.id !== write.editionId && row.editionKey === write.editionKey,
        )
      ) {
        edition.editionKey ??= write.editionKey;
      }
      return true;
    },
    async findAuthorByName(name) {
      full.calls.push(`findAuthorByName:${name}`);
      const exact = full.authors.find((author) => author.name === name);
      if (exact !== undefined) {
        return exact;
      }
      // The real store's placed-name fallback (#175): unsafe characters on
      // one side, the name as it reads on disk on the other.
      const unsafe = full.authors.filter((author) => toPlacedName(author.name) !== author.name);
      const placed = matchPlacedName(unsafe, name, (author) => author.name);
      if (placed.length === 1) {
        return placed[0] ?? null;
      }
      // The real store's folded comparison (#643 review).
      return matchAuthorByFold(full.authors, name);
    },
    async createAuthor(row) {
      const author: FakeAuthor = { id: createdAuthorId(), name: row.name, key: null };
      full.authors.push(author);
      full.calls.push(`createAuthor:${author.id}`);
      return author;
    },
    async findBooksByTitle(authorId, title) {
      full.calls.push(`findBooksByTitle:${authorId}:${title}`);
      const books = full.books.filter((book) => book.authorId === authorId);
      return matchPlacedName(books, title, (book) => book.title);
    },
    async createBook(row) {
      const book: FakeBook = {
        id: createdBookId(),
        authorId: row.authorId,
        title: row.title,
        year: row.year,
        workKey: null,
      };
      full.books.push(book);
      full.calls.push(`createBook:${book.id}`);
      return book;
    },
    async findBookRefsByIsbn(isbn13, isbn10) {
      const refs = new Map<string, BookRefByIsbn>();
      for (const edition of full.editions) {
        const carried =
          (isbn13 !== null && edition.isbn13 === isbn13) ||
          (isbn10 !== null && edition.isbn10 === isbn10);
        if (!carried) {
          continue;
        }
        const book = full.books.find((row) => row.id === edition.bookId);
        if (book !== undefined && !refs.has(book.id)) {
          refs.set(book.id, { bookId: book.id, authorId: book.authorId });
        }
      }
      return [...refs.values()];
    },
    async findAuthorByKey(authorKey) {
      const author = full.authors.find((row) => row.key === authorKey);
      return author === undefined ? null : { id: author.id };
    },
    async findBookByWorkKey(workKey) {
      const book = full.books.find((row) => row.workKey === workKey);
      return book === undefined ? null : { id: book.id };
    },
    async findEditionByEditionKey(editionKey) {
      const edition = full.editions.find((row) => row.editionKey === editionKey);
      return edition === undefined ? null : { id: edition.id, bookId: edition.bookId };
    },
    async backfillAuthorKey(authorId, authorKey) {
      const author = full.authors.find((row) => row.id === authorId);
      if (author === undefined || author.key !== null) {
        return false;
      }
      author.key = authorKey;
      return true;
    },
    async backfillBookWorkKey(bookId, workKey) {
      const book = full.books.find((row) => row.id === bookId);
      if (book === undefined || book.workKey !== null) {
        return false;
      }
      book.workKey = workKey;
      return true;
    },
    async linkEditionFile(write) {
      full.links.push(write);
      const existing = full.editions.find(
        (edition) => edition.libraryFileId === write.libraryFileId,
      );
      if (existing !== undefined) {
        existing.filePath = write.filePath;
        existing.format = write.format;
        existing.quality = write.quality;
        existing.isbn10 ??= write.isbn10 ?? null;
        existing.isbn13 ??= write.isbn13 ?? null;
        const keyFree =
          write.editionKey !== undefined &&
          write.editionKey !== null &&
          !full.editions.some(
            (edition) => edition.id !== existing.id && edition.editionKey === write.editionKey,
          );
        if (keyFree) {
          existing.editionKey ??= write.editionKey ?? null;
        }
        return true;
      }
      const keyFree =
        write.editionKey !== undefined &&
        write.editionKey !== null &&
        !full.editions.some((edition) => edition.editionKey === write.editionKey);
      full.editions.push({
        id: createdEditionId(),
        bookId: write.bookId,
        libraryFileId: write.libraryFileId,
        filePath: write.filePath,
        isbn10: write.isbn10 ?? null,
        isbn13: write.isbn13 ?? null,
        editionKey: keyFree ? (write.editionKey ?? null) : null,
        addedAt: write.addedAt,
        format: write.format,
        quality: write.quality,
      });
      return true;
    },
  };
  return store;
}

function fakeProvider(overrides: Partial<BooksMetadataProvider> = {}): BooksMetadataProvider {
  return {
    searchBooks: vi.fn(async () => [] as BookMetadataSearchHit[]),
    getAuthor: vi.fn(async () => null),
    getWork: vi.fn(async () => null),
    getWorkEditions: vi.fn(async () => [] as BookEditionMetadata[]),
    getEdition: vi.fn(async () => null),
    getEditionByIsbn: vi.fn(async () => null),
    ...overrides,
  };
}

function depsFor(
  store: BookIdentifyStore,
  provider: BooksMetadataProvider = fakeProvider(),
): BookIdentifyDeps {
  return { store, provider, now: () => NOW };
}

function evidence(overrides: Partial<BookFileEvidence> = {}): BookFileEvidence {
  return {
    fileId: 'lf-1',
    filePath: DUNE_PATH,
    absolutePath: `${ROOT}/${DUNE_PATH}`,
    sidecar: null,
    file: null,
    fileStatus: 'ok',
    ...overrides,
  };
}

function details(overrides: Partial<BookFileDetails> = {}): BookFileDetails {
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
    ...overrides,
  };
}

function hit(overrides: Partial<BookMetadataSearchHit> = {}): BookMetadataSearchHit {
  return {
    workKey: null,
    editionKey: null,
    title: 'Dune',
    authorNames: ['Frank Herbert'],
    firstPublishYear: 1965,
    coverImageUrl: null,
    ...overrides,
  };
}

function record(overrides: Partial<BookEditionMetadata> = {}): BookEditionMetadata {
  return {
    editionKey: '/works/OL1W/ED1',
    title: 'Dune',
    publishDate: '1965',
    publishers: ['Ace'],
    isbn10: [],
    isbn13: ['9780441013593'],
    coverImageUrl: null,
    workKey: '/works/OL1W',
    authors: [{ authorKey: '/authors/OL1A' }],
    ...overrides,
  };
}

function work(overrides: Partial<BookWorkMetadata> = {}): BookWorkMetadata {
  return {
    workKey: '/works/OL1W',
    title: 'Dune',
    firstPublishYear: 1965,
    firstPublishDate: null,
    coverImageUrl: null,
    authors: [{ authorKey: '/authors/OL1A' }],
    ...overrides,
  };
}

const DUNE_EPUB_QUALITY: BookFileQuality = { format: 'epub', gradedFrom: 'filename' };

describe('identifyBookFile — step 1: the link stands', () => {
  it('keeps an edition that already points at the file and calls nothing', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
      editions: [
        {
          id: 'ed-1',
          bookId: 'book-1',
          libraryFileId: 'lf-1',
          filePath: null,
          isbn10: null,
          isbn13: null,
          editionKey: null,
          addedAt: null,
          format: null,
          quality: null,
        },
      ],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(provider.searchBooks).not.toHaveBeenCalled();
    expect(provider.getEditionByIsbn).not.toHaveBeenCalled();
    expect(store.state.links).toEqual([]);
    expect(store.state.calls).toEqual(['editionsOfFile']);
  });

  it('sets the file link on the row the sync wrote by path (#687 review)', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
      editions: [
        {
          id: 'ed-1',
          bookId: 'book-1',
          libraryFileId: null,
          filePath: `${ROOT}/${DUNE_PATH}`,
          isbn10: null,
          isbn13: null,
          editionKey: null,
          addedAt: null,
          format: null,
          quality: null,
        },
      ],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    // The sync reported the path but never linked the file, and playback
    // needs that link — identification sets it here (#687 review). The
    // row's book stays: the server's attribution outranks a guess.
    const edition = store.state.editions[0];
    expect(edition?.libraryFileId).toBe('lf-1');
    expect(edition?.isbn13).toBe('9780441013593');
    expect(store.state.books).toHaveLength(1);
    expect(provider.getEditionByIsbn).not.toHaveBeenCalled();
  });

  it('does not match a row by its path in another root folder (#687 review)', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'Something Else', year: null, workKey: null },
      ],
      editions: [
        {
          id: 'ed-1',
          bookId: 'book-1',
          libraryFileId: null,
          filePath: `/media/other/${DUNE_PATH}`,
          isbn10: null,
          isbn13: null,
          editionKey: null,
          addedAt: null,
          format: null,
          quality: null,
        },
      ],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    // The absolute path carries the root folder in itself: the row under
    // /media/other is not the file under /media/books (#687 review).
    expect(store.state.editions[0]?.libraryFileId).toBeNull();
    expect(provider.searchBooks).toHaveBeenCalledWith('title:"Dune" author:"Frank Herbert"');
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
  });

  it('lets a file-linked row stand beside a path-only row', async () => {
    const store = fakeStore({
      editions: [
        {
          id: 'ed-1',
          bookId: 'book-1',
          libraryFileId: null,
          filePath: `${ROOT}/${DUNE_PATH}`,
          isbn10: null,
          isbn13: null,
          editionKey: null,
          addedAt: null,
          format: null,
          quality: null,
        },
        {
          id: 'ed-2',
          bookId: 'book-2',
          libraryFileId: 'lf-1',
          filePath: null,
          isbn10: null,
          isbn13: null,
          editionKey: null,
          addedAt: null,
          format: null,
          quality: null,
        },
      ],
    });
    const outcome = await identifyBookFile(depsFor(store), evidence());
    // A file-linked row is the file's own answer — it stands, and the
    // path-only row stays unlinked for the file that owns it.
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-2', created: false });
    expect(store.state.editions[0]?.libraryFileId).toBeNull();
    expect(store.state.calls).toEqual(['editionsOfFile']);
  });

  it('throws when the row gained a link meanwhile', async () => {
    const store = fakeStore(
      {
        editions: [
          {
            id: 'ed-1',
            bookId: 'book-1',
            libraryFileId: null,
            filePath: `${ROOT}/${DUNE_PATH}`,
            isbn10: null,
            isbn13: null,
            editionKey: null,
            addedAt: null,
            format: null,
            quality: null,
          },
        ],
      },
      { adoptFails: true },
    );
    // #521's posture: never fight a link that came in under the run — the
    // file keeps its state, and the next run identifies it again.
    await expect(identifyBookFile(depsFor(store), evidence())).rejects.toThrow(
      'The edition was linked to another file meanwhile',
    );
  });
});

describe('identifyBookFile — step 2: a damaged file', () => {
  it('records an unreadable file with no sidecar and calls nothing', async () => {
    const store = fakeStore();
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ fileStatus: 'unreadable', file: null, sidecar: null }),
    );
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'unreadable_file', candidates: [] });
    expect(provider.searchBooks).not.toHaveBeenCalled();
    expect(provider.getEditionByIsbn).not.toHaveBeenCalled();
    expect(store.state.links).toEqual([]);
    expect(store.state.calls).toEqual(['editionsOfFile']);
  });

  it('goes on with a sidecar ISBN when the container could not be read', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
      editions: [
        {
          id: 'ed-1',
          bookId: 'book-1',
          libraryFileId: null,
          filePath: null,
          isbn10: null,
          isbn13: '9780441013593',
          editionKey: null,
          addedAt: null,
          format: null,
          quality: null,
        },
      ],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        fileStatus: 'unreadable',
        file: null,
        sidecar: details({ isbn13: '9780441013593' }),
      }),
    );
    // A sidecar that parsed still speaks for the damaged file (#643).
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(provider.getEditionByIsbn).not.toHaveBeenCalled();
  });

  it('lets a sidecar title and author carry a damaged file to a tracked book', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
    });
    const outcome = await identifyBookFile(
      depsFor(store),
      evidence({
        fileStatus: 'unreadable',
        file: null,
        sidecar: details({ title: 'Dune', authors: ['Frank Herbert'] }),
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
  });
});

describe('identifyBookFile — step 3: an ISBN is identity', () => {
  it('links the one tracked book carrying the ISBN, without a provider call', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
      editions: [
        {
          id: 'ed-1',
          bookId: 'book-1',
          libraryFileId: null,
          filePath: null,
          isbn10: null,
          isbn13: '9780441013593',
          editionKey: null,
          addedAt: null,
          format: null,
          quality: null,
        },
      ],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(provider.getEditionByIsbn).not.toHaveBeenCalled();
    expect(provider.searchBooks).not.toHaveBeenCalled();
    // One file owns one edition row (#639): the file's own row is written
    // beside the ISBN-carrying shell, carrying what the file proved.
    expect(store.state.links[0]).toEqual({
      bookId: 'book-1',
      libraryFileId: 'lf-1',
      filePath: `${ROOT}/${DUNE_PATH}`,
      format: 'epub',
      quality: DUNE_EPUB_QUALITY,
      addedAt: NOW,
      isbn10: null,
      isbn13: '9780441013593',
      editionKey: null,
    });
    expect(store.state.editions[0]).toMatchObject({ libraryFileId: null });
  });

  it('falls past an ISBN tie to the provider, then to the name rules', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null },
        { id: 'book-2', authorId: 'author-1', title: 'Messiah', year: null, workKey: null },
      ],
      editions: [
        {
          id: 'ed-1',
          bookId: 'book-1',
          libraryFileId: null,
          filePath: null,
          isbn10: null,
          isbn13: '9780441013593',
          editionKey: null,
          addedAt: null,
          format: null,
          quality: null,
        },
        {
          id: 'ed-2',
          bookId: 'book-2',
          libraryFileId: null,
          filePath: null,
          isbn10: null,
          isbn13: '9780441013593',
          editionKey: null,
          addedAt: null,
          format: null,
          quality: null,
        },
      ],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    // Two books carry the ISBN: a tie, never a coin flip — the provider
    // answers nothing, and the name rules settle it (#175's rules).
    expect(provider.getEditionByIsbn).toHaveBeenCalledWith('9780441013593');
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(provider.searchBooks).not.toHaveBeenCalled();
  });

  it('adopts the work the ISBN record names', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: '/works/OL1W' },
      ],
    });
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () => record()),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(store.state.links[0]).toMatchObject({
      bookId: 'book-1',
      editionKey: '/works/OL1W/ED1',
      isbn13: '9780441013593',
    });
    expect(store.state.books).toHaveLength(1);
    expect(provider.searchBooks).not.toHaveBeenCalled();
    expect(provider.getAuthor).not.toHaveBeenCalled();
  });

  it('adopts the edition the record key names', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
      editions: [
        {
          id: 'ed-1',
          bookId: 'book-1',
          libraryFileId: null,
          filePath: null,
          isbn10: null,
          isbn13: null,
          editionKey: '/works/OL1W/ED1',
          addedAt: null,
          format: null,
          quality: null,
        },
      ],
    });
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () => record({ workKey: '/works/OL9X' })),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(store.state.links[0]).toMatchObject({ bookId: 'book-1', editionKey: '/works/OL1W/ED1' });
  });

  it('creates author and book from the record when nothing is tracked', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () => record()),
      // The created book's year is the work's (#643 review) — the record's
      // work key is asked of the provider.
      getWork: vi.fn(async () => work()),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    expect(store.state.authors[0]).toMatchObject({ name: 'Frank Herbert', key: '/authors/OL1A' });
    expect(store.state.books[0]).toMatchObject({
      title: 'Dune',
      year: 1965,
      workKey: '/works/OL1W',
    });
    expect(store.state.links[0]).toEqual({
      bookId: 'book-1',
      libraryFileId: 'lf-1',
      filePath: `${ROOT}/${DUNE_PATH}`,
      format: 'epub',
      quality: DUNE_EPUB_QUALITY,
      addedAt: NOW,
      isbn10: null,
      isbn13: '9780441013593',
      editionKey: '/works/OL1W/ED1',
    });
    expect(provider.searchBooks).not.toHaveBeenCalled();
  });

  it('resolves the author name through the provider when the file claims none', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () =>
        record({
          workKey: null,
          editionKey: '/works/OLX/EDX',
          authors: [{ authorKey: '/authors/OL9A' }],
          title: 'Dune',
          publishDate: null,
        }),
      ),
      getAuthor: vi.fn(async () => ({
        authorKey: '/authors/OL9A',
        name: 'Frank Herbert',
        personalName: null,
        alternateNames: [],
        birthDate: null,
        deathDate: null,
        works: [],
      })),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'book.epub',
        absolutePath: `${ROOT}/book.epub`,
        file: details({ isbn13: '9780441013593' }),
      }),
    );
    expect(provider.getAuthor).toHaveBeenCalledWith('/authors/OL9A');
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    expect(store.state.books[0]).toMatchObject({ title: 'Dune', year: null, workKey: null });
    expect(store.state.links[0]).toMatchObject({ editionKey: '/works/OLX/EDX' });
  });

  it('falls to the name rules when the record carries no author to create by', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
    });
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () =>
        record({ workKey: null, editionKey: '/works/OL1W/ED1', authors: [] }),
      ),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'book.epub',
        absolutePath: `${ROOT}/book.epub`,
        file: details({ isbn13: '9780441013593' }),
      }),
    );
    // No author name anywhere: the record cannot create a row, and the
    // file's own claims name nothing either — recorded, not guessed.
    expect(provider.getAuthor).not.toHaveBeenCalled();
    expect(provider.searchBooks).not.toHaveBeenCalled();
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
  });

  it('takes the ISBN from the sidecar, not the file (#643)', async () => {
    const store = fakeStore();
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        sidecar: details({ isbn13: '9781111111111' }),
        file: details({ isbn13: '9780441013593' }),
      }),
    );
    expect(provider.getEditionByIsbn).toHaveBeenCalledWith('9781111111111');
    expect(provider.getEditionByIsbn).not.toHaveBeenCalledWith('9780441013593');
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
  });

  it.each(
    ['unreachable', 'timeout', 'rate_limited', 'upstream', 'invalid_response'] as const,
  )('waits when the ISBN lookup cannot happen right now (%s)', async (reason) => {
    const store = fakeStore();
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () => {
        throw new BooksMetadataError(reason);
      }),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    // A provider that cannot be reached leaves the file waiting for the
    // next run, never recorded as unknown (#687 review's rule).
    expect(outcome).toEqual({ outcome: 'waiting', reason });
    expect(provider.searchBooks).not.toHaveBeenCalled();
    expect(store.state.links).toEqual([]);
  });

  it('falls through when the ISBN lookup answers not_found', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
    });
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () => {
        throw new BooksMetadataError('not_found');
      }),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    // not_found is the fall-through, never a wait: the name rules go on.
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(provider.searchBooks).not.toHaveBeenCalled();
  });

  it('waits when the author resolution cannot happen right now', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () =>
        record({
          workKey: null,
          editionKey: '/works/OLX/EDX',
          authors: [{ authorKey: '/authors/OL9A' }],
          title: 'Dune',
          publishDate: null,
        }),
      ),
      getAuthor: vi.fn(async () => {
        throw new BooksMetadataError('timeout');
      }),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'book.epub',
        absolutePath: `${ROOT}/book.epub`,
        file: details({ isbn13: '9780441013593' }),
      }),
    );
    expect(outcome).toEqual({ outcome: 'waiting', reason: 'timeout' });
    expect(store.state.links).toEqual([]);
  });
});

describe('identifyBookFile — step 4: the author and title against tracked books', () => {
  it('links the tracked book under the claimed author', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(provider.searchBooks).not.toHaveBeenCalled();
    expect(provider.getEditionByIsbn).not.toHaveBeenCalled();
    expect(store.state.links[0]).toMatchObject({
      bookId: 'book-1',
      isbn10: null,
      isbn13: null,
      editionKey: null,
    });
  });

  it('breaks several same-title rows with the known year', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null },
        { id: 'book-2', authorId: 'author-1', title: 'Dune', year: 2021, workKey: null },
      ],
    });
    const outcome = await identifyBookFile(
      depsFor(store),
      evidence({
        filePath: 'Frank Herbert/Dune (2021)/Dune - Frank Herbert.epub',
        absolutePath: `${ROOT}/Frank Herbert/Dune (2021)/Dune - Frank Herbert.epub`,
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-2', created: false });
  });

  it('leaves a tie that survives the year ambiguous, and never creates beside it', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null },
        { id: 'book-2', authorId: 'author-1', title: 'Dune', year: 2021, workKey: null },
      ],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'Frank Herbert/Dune/Dune - Frank Herbert.epub',
        absolutePath: `${ROOT}/Frank Herbert/Dune/Dune - Frank Herbert.epub`,
      }),
    );
    expect(outcome).toEqual({
      outcome: 'unidentified',
      reason: 'no_clear_match',
      candidates: [
        { tmdbId: null, movieId: null, bookId: 'book-1', workKey: null, title: 'Dune', year: 1965 },
        { tmdbId: null, movieId: null, bookId: 'book-2', workKey: null, title: 'Dune', year: 2021 },
      ],
    });
    // A person chooses (#645): identification never creates beside rows
    // it cannot separate, and the search that followed found nothing.
    expect(store.state.books).toHaveLength(2);
    expect(store.state.links).toEqual([]);
  });

  it('tries each claimed author in order', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-b', name: 'Brian Herbert', key: null }],
      books: [{ id: 'book-b', authorId: 'author-b', title: 'Dune', year: null, workKey: null }],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ sidecar: details({ title: 'Dune', authors: ['Frank Herbert', 'Brian Herbert'] }) }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-b', created: false });
    expect(store.state.calls.filter((call) => call.startsWith('findAuthorByName:'))).toEqual([
      'findAuthorByName:Frank Herbert',
      'findAuthorByName:Brian Herbert',
    ]);
    expect(provider.searchBooks).not.toHaveBeenCalled();
  });

  it('matches a title the placed-name rule reads like (#175)', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'Dune/Messiah', year: 1965, workKey: null },
      ],
    });
    const outcome = await identifyBookFile(
      depsFor(store),
      evidence({ sidecar: details({ title: 'Dune Messiah', authors: ['Frank Herbert'] }) }),
    );
    // The sidecar's title wins over the path's, and the tracked title
    // reads like it once its unsafe character is placed (#175).
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
  });
});

describe('identifyBookFile — step 5: the OpenLibrary search', () => {
  it('searches with the title and author qualifiers and creates from a clear hit', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [hit({ workKey: '/works/OL2W', editionKey: '/works/OL2W/ED2' })]),
    });
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    expect(provider.searchBooks).toHaveBeenCalledWith('title:"Dune" author:"Frank Herbert"');
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    expect(store.state.books[0]).toMatchObject({
      title: 'Dune',
      year: 1965,
      workKey: '/works/OL2W',
    });
    expect(store.state.authors[0]).toMatchObject({ name: 'Frank Herbert', key: null });
    expect(store.state.links[0]).toMatchObject({
      bookId: 'book-1',
      editionKey: '/works/OL2W/ED2',
      isbn13: null,
    });
  });

  it('adopts the work the clear hit names', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [
        // A different title: step 4's tracked-book rules must not settle
        // this first, or the search the test is about never runs.
        { id: 'book-1', authorId: 'author-1', title: 'Dune Companion', year: 1965, workKey: '/works/OL2W' },
      ],
    });
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [hit({ workKey: '/works/OL2W', editionKey: '/works/OL2W/ED2' })]),
    });
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(store.state.links[0]).toMatchObject({ bookId: 'book-1', editionKey: '/works/OL2W/ED2' });
    expect(store.state.books).toHaveLength(1);
  });

  it('adopts the edition the clear hit key names', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [
        // A different title: the tracked rules must not settle first, or
        // the key-carrying edition the search finds is never reached.
        { id: 'book-1', authorId: 'author-1', title: 'Dune Companion', year: 1965, workKey: null },
      ],
      editions: [
        {
          id: 'ed-1',
          bookId: 'book-1',
          libraryFileId: null,
          filePath: null,
          isbn10: null,
          isbn13: null,
          editionKey: '/works/OL2W/ED2',
          addedAt: null,
          format: null,
          quality: null,
        },
      ],
    });
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [hit({ workKey: null, editionKey: '/works/OL2W/ED2' })]),
    });
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(store.state.links[0]).toMatchObject({ bookId: 'book-1', editionKey: '/works/OL2W/ED2' });
  });

  it('lets a person choose when same-title rows survive beside a clear hit', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null },
        { id: 'book-2', authorId: 'author-1', title: 'Dune', year: 2021, workKey: null },
      ],
    });
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [hit({ workKey: '/works/OL2W', editionKey: '/works/OL2W/ED2' })]),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'Frank Herbert/Dune/Dune - Frank Herbert.epub',
        absolutePath: `${ROOT}/Frank Herbert/Dune/Dune - Frank Herbert.epub`,
      }),
    );
    // The hit does not settle the same-title rows, and a new row beside
    // them would (#640's rule): the candidates carry both sides.
    expect(outcome).toEqual({
      outcome: 'unidentified',
      reason: 'no_clear_match',
      candidates: [
        { tmdbId: null, movieId: null, bookId: 'book-1', workKey: null, title: 'Dune', year: 1965 },
        { tmdbId: null, movieId: null, bookId: 'book-2', workKey: null, title: 'Dune', year: 2021 },
        {
          tmdbId: null,
          movieId: null,
          bookId: null,
          workKey: '/works/OL2W',
          title: 'Dune',
          year: 1965,
        },
      ],
    });
    expect(store.state.books).toHaveLength(2);
    expect(store.state.links).toEqual([]);
  });

  it('does not search a title with no author claim beside it', async () => {
    const store = fakeStore();
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'Dune.epub',
        absolutePath: `${ROOT}/Dune.epub`,
        file: details({ title: 'Dune' }),
      }),
    );
    // OpenLibrary's index answers a bare title with every book that shares
    // one, and the clear-match rule's author side has nothing to hold on.
    expect(provider.searchBooks).not.toHaveBeenCalled();
    expect(provider.getEditionByIsbn).not.toHaveBeenCalled();
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
  });

  it('replaces a quote the index cannot parse (#643)', async () => {
    const store = fakeStore();
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ sidecar: details({ title: 'Dune: A "Classic"', authors: ['Frank Herbert'] }) }),
    );
    // A qualifier the index cannot parse answers nothing, and nothing is
    // the honest answer to a name it cannot express.
    expect(provider.searchBooks).toHaveBeenCalledWith(
      'title:"Dune: A  Classic" author:"Frank Herbert"',
    );
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
  });

  it('keeps a hit whose title does not fold to the claim', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [hit({ title: 'Dune Messiah', workKey: '/works/OL3W' })]),
    });
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    expect(outcome).toEqual({
      outcome: 'unidentified',
      reason: 'no_clear_match',
      candidates: [
        {
          tmdbId: null,
          movieId: null,
          bookId: null,
          workKey: '/works/OL3W',
          title: 'Dune Messiah',
          year: 1965,
        },
      ],
    });
  });

  it('keeps a hit whose author names do not carry the claim', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [hit({ authorNames: ['Brian Herbert'], workKey: '/works/OL4W' })]),
    });
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    expect(outcome).toEqual({
      outcome: 'unidentified',
      reason: 'no_clear_match',
      candidates: [
        { tmdbId: null, movieId: null, bookId: null, workKey: '/works/OL4W', title: 'Dune', year: 1965 },
      ],
    });
  });

  it('takes a "Last, First" claim to the author the fold names (#707 second review, point 2)', async () => {
    // #707 second review: "Herbert, Frank" without an ISBN matched nothing —
    // scaleHits compared with the title fold, which reads the comma as two
    // names. The author fold reads them as one, and the hit stands: the
    // book is born under the tracked author's name, no second author made.
    // #713 review, point 2: the search asks for the turned-around name —
    // the index reads a quoted phrase as written, and "Herbert, Frank" in
    // the other order may find nothing there.
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
    });
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [hit({ workKey: '/works/OL1W' })]),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        sidecar: details({ title: 'Dune', authors: ['Herbert, Frank'] }),
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    expect(provider.searchBooks).toHaveBeenCalledWith('title:"Dune" author:"Frank Herbert"');
    // The tracked author stands; the book is born under his name.
    expect(store.state.authors).toHaveLength(1);
    expect(store.state.books[0]).toMatchObject({
      authorId: 'author-1',
      title: 'Dune',
      year: 1965,
      workKey: '/works/OL1W',
    });
  });

  it('saves a new author under the name the search result gives (#713 review, point 2)', async () => {
    // #713 review: the file's "Herbert, Frank" claim was saved as the new
    // author's name — a row no lookup of its own finds. The search asks
    // for the turned-around name, and the row is born under the result's
    // own spelling.
    const store = fakeStore();
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [hit({ workKey: '/works/OL1W' })]),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        sidecar: details({ title: 'Dune', authors: ['Herbert, Frank'] }),
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    expect(provider.searchBooks).toHaveBeenCalledWith('title:"Dune" author:"Frank Herbert"');
    expect(store.state.authors).toHaveLength(1);
    expect(store.state.authors[0]?.name).toBe('Frank Herbert');
  });

  it('breaks hit years the way the shared rule does — the same year wins', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [
        hit({ workKey: '/w1', firstPublishYear: 1965 }),
        hit({ workKey: '/w2', firstPublishYear: 2021 }),
      ]),
    });
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    expect(store.state.books[0]).toMatchObject({ title: 'Dune', year: 1965, workKey: '/w1' });
  });

  it('lets a hit one year apart stand', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [hit({ workKey: '/w1', firstPublishYear: 1966 })]),
    });
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    expect(store.state.books[0]).toMatchObject({ title: 'Dune', year: 1966 });
  });

  it('leaves two title-equal hits of another year ambiguous', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [
        hit({ workKey: '/w1', firstPublishYear: 1965 }),
        hit({ workKey: '/w2', firstPublishYear: 2021 }),
      ]),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'Frank Herbert/Dune/Dune - Frank Herbert.epub',
        absolutePath: `${ROOT}/Frank Herbert/Dune/Dune - Frank Herbert.epub`,
      }),
    );
    // With no parsed year the years prove nothing either way: several
    // title-equal hits are ambiguity, never a coin flip (#640's rule).
    expect(outcome).toEqual({
      outcome: 'unidentified',
      reason: 'no_clear_match',
      candidates: [
        { tmdbId: null, movieId: null, bookId: null, workKey: '/w1', title: 'Dune', year: 1965 },
        { tmdbId: null, movieId: null, bookId: null, workKey: '/w2', title: 'Dune', year: 2021 },
      ],
    });
    expect(store.state.books).toHaveLength(0);
  });

  it.each(
    ['unreachable', 'timeout', 'rate_limited', 'upstream', 'invalid_response'] as const,
  )('waits when the search cannot happen right now (%s)', async (reason) => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => {
        throw new BooksMetadataError(reason);
      }),
    });
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    expect(outcome).toEqual({ outcome: 'waiting', reason });
    expect(store.state.links).toEqual([]);
  });

  it('falls through when the search answers not_found', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => {
        throw new BooksMetadataError('not_found');
      }),
    });
    const outcome = await identifyBookFile(depsFor(store, provider), evidence());
    // not_found is no hits, never a wait: the file is recorded as
    // unidentified with nothing to go on.
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
  });
});

describe('identifyBookFile — the claims merge', () => {
  it('the sidecar outranks the file, the file outranks the path', async () => {
    const store = fakeStore();
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        sidecar: details({
          title: 'Sidecar Title',
          authors: ['Sidecar Author'],
          isbn13: '9781111111111',
        }),
        file: details({ title: 'File Title', authors: ['File Author'], isbn13: '9782222222222' }),
        filePath: 'Path Author/Path Book (1999)/file.epub',
        absolutePath: `${ROOT}/Path Author/Path Book (1999)/file.epub`,
      }),
    );
    expect(provider.getEditionByIsbn).toHaveBeenCalledWith('9781111111111');
    expect(provider.searchBooks).toHaveBeenCalledWith('title:"Sidecar Title" author:"Sidecar Author"');
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
  });

  it('the year merge picks the sidecar year over the file and the path', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Sidecar Author', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'Sidecar Title', year: 2001, workKey: null },
        { id: 'book-2', authorId: 'author-1', title: 'Sidecar Title', year: 2002, workKey: null },
      ],
    });
    const outcome = await identifyBookFile(
      depsFor(store),
      evidence({
        sidecar: details({ title: 'Sidecar Title', authors: ['Sidecar Author'], year: 2001 }),
        file: details({ title: 'File Title', year: 2002 }),
        filePath: 'Sidecar Author/Sidecar Title (1999)/file.epub',
        absolutePath: `${ROOT}/Sidecar Author/Sidecar Title (1999)/file.epub`,
      }),
    );
    // The sidecar's year breaks the tie — not the file's (2002) and not
    // the path's (1999): authority order, field by field.
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
  });

  it('dedupes an author claimed twice', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-b', name: 'Brian Herbert', key: null }],
      books: [{ id: 'book-b', authorId: 'author-b', title: 'Dune', year: null, workKey: null }],
    });
    const outcome = await identifyBookFile(
      depsFor(store),
      evidence({
        sidecar: details({ title: 'Dune', authors: ['Frank Herbert'] }),
        file: details({ title: 'Dune', authors: [' Frank Herbert ', 'Brian Herbert'] }),
      }),
    );
    // The name claimed in three sources is tried once, trimmed.
    expect(
      store.state.calls.filter((call) => call === 'findAuthorByName:Frank Herbert'),
    ).toHaveLength(1);
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-b', created: false });
  });
});

describe('identifyBookFile — the candidates', () => {
  it('caps the candidates at five, tracked rows first', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null },
        { id: 'book-2', authorId: 'author-1', title: 'Dune', year: 2021, workKey: null },
        { id: 'book-3', authorId: 'author-1', title: 'Dune', year: null, workKey: null },
      ],
    });
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [
        hit({ workKey: '/w1', firstPublishYear: 1965 }),
        hit({ workKey: '/w2', firstPublishYear: 2021 }),
        hit({ workKey: '/w3', firstPublishYear: null }),
        hit({ workKey: '/w4', firstPublishYear: 1990 }),
      ]),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'Frank Herbert/Dune/Dune - Frank Herbert.epub',
        absolutePath: `${ROOT}/Frank Herbert/Dune/Dune - Frank Herbert.epub`,
      }),
    );
    // A bounded handful, never a search dump (#645): tracked rows first —
    // they can be used as they are — then the search's top hits.
    expect(outcome).toEqual({
      outcome: 'unidentified',
      reason: 'no_clear_match',
      candidates: [
        { tmdbId: null, movieId: null, bookId: 'book-1', workKey: null, title: 'Dune', year: 1965 },
        { tmdbId: null, movieId: null, bookId: 'book-2', workKey: null, title: 'Dune', year: 2021 },
        { tmdbId: null, movieId: null, bookId: 'book-3', workKey: null, title: 'Dune', year: null },
        { tmdbId: null, movieId: null, bookId: null, workKey: '/w1', title: 'Dune', year: 1965 },
        { tmdbId: null, movieId: null, bookId: null, workKey: '/w2', title: 'Dune', year: 2021 },
      ],
    });
    expect(store.state.books).toHaveLength(3);
    expect(store.state.links).toEqual([]);
  });

  it('records a file whose every source says nothing', async () => {
    const store = fakeStore();
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ filePath: 'cover.epub', absolutePath: `${ROOT}/cover.epub` }),
    );
    expect(provider.searchBooks).not.toHaveBeenCalled();
    expect(provider.getEditionByIsbn).not.toHaveBeenCalled();
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
  });
});

describe('identifyBookFile — one book, many formats (#643)', () => {
  it('puts two formats of one book on one book, as two editions', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
    });
    const first = await identifyBookFile(depsFor(store), evidence({ fileId: 'lf-1' }));
    const second = await identifyBookFile(
      depsFor(store),
      evidence({
        fileId: 'lf-2',
        filePath: 'Frank Herbert/Dune (1965)/Dune - Frank Herbert.pdf',
        absolutePath: `${ROOT}/Frank Herbert/Dune (1965)/Dune - Frank Herbert.pdf`,
      }),
    );
    expect(first).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(second).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    // One file owns one edition row; one book owns both files' rows — the
    // issue's own case: formats of one book are editions of that book.
    expect(store.state.links).toHaveLength(2);
    expect(store.state.links[0]).toMatchObject({ bookId: 'book-1', format: 'epub' });
    expect(store.state.links[1]).toMatchObject({ bookId: 'book-1', format: 'pdf' });
    expect(store.state.editions).toHaveLength(2);
    expect(store.state.editions.map((edition) => edition.bookId)).toEqual(['book-1', 'book-1']);
  });
});

describe('foldAuthorName (#643 review: one author, many spellings)', () => {
  it('folds dots, spacing and "Last, First" into one name', () => {
    // #643 review: "J.R.R. Tolkien", "J. R. R. Tolkien" and
    // "Tolkien, J.R.R." made three authors — the fold is one.
    expect(foldAuthorName('J.R.R. Tolkien')).toBe('j r r tolkien');
    expect(foldAuthorName('J. R. R. Tolkien')).toBe('j r r tolkien');
    expect(foldAuthorName('Tolkien, J.R.R.')).toBe('j r r tolkien');
    expect(foldAuthorName('tolkien, j r r')).toBe('j r r tolkien');
  });

  it('lowercases and collapses, and swaps only a full "Last, First"', () => {
    expect(foldAuthorName('Frank Herbert')).toBe('frank herbert');
    expect(foldAuthorName('  Frank   Herbert ')).toBe('frank herbert');
    // A comma with nothing on one side is no swap — the name stays as
    // written, and the fold leaves its comma no more than the title fold.
    expect(foldAuthorName('Dune,')).toBe('dune');
  });

  it('folds the accents, apostrophes and hyphens the title fold evened out (#713 review, point 1)', () => {
    // #713 review: the fold that reads the comma stopped even out what
    // the title fold did — these EPUBs identified on main and ended as
    // no_clear_match here. The fold is the placement turn-around and then
    // the title fold, so both spellings land on one name.
    expect(foldAuthorName('Gabriel Garcia Marquez')).toBe(foldAuthorName('Gabriel García Márquez'));
    expect(foldAuthorName("Tim O'Brien")).toBe(foldAuthorName('Tim O’Brien'));
    expect(foldAuthorName('Jean Paul Sartre')).toBe(foldAuthorName('Jean-Paul Sartre'));
  });
});

describe('turnPlacedName (#713 review, point 2)', () => {
  it('turns "Last, First" around and leaves every other spelling as written', () => {
    // The search asks for the turned-around name: a quoted phrase the
    // index reads in the other order may find nothing, and the turned
    // name does not depend on that.
    expect(turnPlacedName('Herbert, Frank')).toBe('Frank Herbert');
    expect(turnPlacedName('  Herbert, Frank  ')).toBe('Frank Herbert');
    expect(turnPlacedName('Frank Herbert')).toBe('Frank Herbert');
    expect(turnPlacedName('J.R.R. Tolkien')).toBe('J.R.R. Tolkien');
    // A comma with nothing on one side is no placement.
    expect(turnPlacedName('Dune,')).toBe('Dune,');
    expect(turnPlacedName('')).toBe('');
  });

  it('does not take a suffix for a first name', () => {
    for (const name of [
      'Martin Luther King, Jr.',
      'William Strunk, Jr',
      'Henry Louis Gates, III',
      'Oliver Sacks, M.D.',
      'Jane Roe, PhD',
    ]) {
      expect(turnPlacedName(name)).toBe(name);
    }
    expect(foldAuthorName('Martin Luther King, Jr.')).toBe(foldAuthorName('Martin Luther King Jr.'));
    // Behind a last name alone, "M.D." is a pair of initials.
    expect(turnPlacedName('Smith, M.D.')).toBe('M.D. Smith');
    // Both at once: the name turns around and the suffix stays last.
    expect(turnPlacedName('King, Martin Luther, Jr.')).toBe('Martin Luther King Jr.');
  });
});

describe('matchAuthorByFold', () => {
  const plain = { name: 'Gabriel Garcia Marquez' };
  const accented = { name: 'Gabriel García Márquez' };

  it('takes the only author the fold names', () => {
    expect(matchAuthorByFold([accented], 'Garcia Marquez, Gabriel')).toBe(accented);
    expect(matchAuthorByFold([accented], 'Frank Herbert')).toBeNull();
  });

  it('settles a tie by the spelling, and says so when it cannot', () => {
    const rows = [plain, accented];
    expect(matchAuthorByFold(rows, 'Garcia Marquez, Gabriel')).toBe(plain);
    expect(matchAuthorByFold(rows, 'García Márquez, Gabriel')).toBe(accented);
    expect(matchAuthorByFold(rows, 'Gabriel García Marquez')).toBe('tied');
  });

  it('matches nobody for a name that folds to nothing', () => {
    expect(matchAuthorByFold([{ name: '????????' }], '???? ??????')).toBeNull();
  });
});

describe('identifyBookFile — author names that are unreadable, tied or carry a suffix', () => {
  const edition = {
    editionKey: 'OL9M',
    title: 'Another Book',
    publishDate: '1990',
    publishers: [],
    isbn10: [],
    isbn13: ['9780441013593'],
    coverImageUrl: null,
    workKey: null,
    authors: [],
  };

  it('does not put a book under another unreadable author', async () => {
    const store = fakeStore({ authors: [{ id: 'author-1', name: '????????', key: null }] });
    const provider = fakeProvider({ getEditionByIsbn: vi.fn(async () => edition) });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ sidecar: details({ authors: ['???? ??????'], isbn13: '9780441013593' }) }),
    );
    expect(outcome).toMatchObject({ outcome: 'linked', created: true });
    expect(store.state.books[0]?.authorId).not.toBe('author-1');
    expect(store.state.authors).toHaveLength(2);
  });

  it('creates nothing beside authors it cannot tell apart', async () => {
    const store = fakeStore({
      authors: [
        { id: 'author-1', name: 'Gabriel Garcia Marquez', key: null },
        { id: 'author-2', name: 'Gabriel García Márquez', key: null },
      ],
    });
    const provider = fakeProvider({ getEditionByIsbn: vi.fn(async () => edition) });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        sidecar: details({
          title: 'Another Book',
          authors: ['Gabriel García Marquez'],
          isbn13: '9780441013593',
        }),
      }),
    );
    expect(outcome).toMatchObject({ outcome: 'unidentified', reason: 'no_clear_match' });
    expect(store.state.authors).toHaveLength(2);
    expect(store.state.books).toHaveLength(0);
  });

  it('finds "Martin Luther King, Jr." in the search', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [
        hit({
          title: 'Strength to Love',
          authorNames: ['Martin Luther King Jr.'],
          workKey: 'OL7W',
        }),
      ]),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        sidecar: details({ title: 'Strength to Love', authors: ['Martin Luther King, Jr.'] }),
      }),
    );
    expect(outcome).toMatchObject({ outcome: 'linked', created: true });
    expect(provider.searchBooks).toHaveBeenCalledWith(
      'title:"Strength to Love" author:"Martin Luther King, Jr."',
    );
  });
});

describe('identifyBookFile — #643 review: the edition year does not rule out the match', () => {
  it('takes the lone title-and-author hit whatever the file claims the year is', async () => {
    // #643 review: Dune with dc:date 2003 — the year of an edition must
    // not rule out the only match by title and author.
    const store = fakeStore();
    const provider = fakeProvider({
      searchBooks: vi.fn(async () => [hit({ workKey: '/works/OL1W', firstPublishYear: 1965 })]),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ title: 'Dune', authors: ['Frank Herbert'], year: 2003 }) }),
    );
    expect(provider.searchBooks).toHaveBeenCalledWith('title:"Dune" author:"Frank Herbert"');
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    // The created book carries the work's year, not the file's claim.
    expect(store.state.books[0]).toMatchObject({
      title: 'Dune',
      year: 1965,
      workKey: '/works/OL1W',
    });
  });
});

describe('identifyBookFile — #643 review: look before creating', () => {
  it('links the tracked book an ISBN record names instead of making a second one', async () => {
    // #643 review: a tracked "Dune" born without a work key and a file
    // whose ISBN resolves here are one book, not two — and the keys ride
    // on the rows that were already there.
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
    });
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () => record()),
      getWork: vi.fn(async () => work()),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    expect(store.state.books).toHaveLength(1);
    expect(store.state.books[0]).toMatchObject({ workKey: '/works/OL1W' });
    expect(store.state.authors[0]).toMatchObject({ key: '/authors/OL1A' });
    expect(store.state.calls.some((call) => call.startsWith('createBook'))).toBe(false);
    expect(store.state.links[0]).toMatchObject({ bookId: 'book-1', editionKey: '/works/OL1W/ED1' });
  });

  it('reports the ambiguity when same-title rows survive the look', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null },
        { id: 'book-2', authorId: 'author-1', title: 'Dune', year: 2021, workKey: null },
      ],
    });
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () => record()),
      getWork: vi.fn(async () => work()),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'Dune.epub',
        absolutePath: `${ROOT}/Dune.epub`,
        file: details({ isbn13: '9780441013593', title: 'Dune', authors: ['Frank Herbert'] }),
      }),
    );
    // The record cannot pick between the two rows: the name rules go on
    // and report the ambiguity — a person chooses (#640's rule).
    expect(outcome).toEqual({
      outcome: 'unidentified',
      reason: 'no_clear_match',
      candidates: [
        { tmdbId: null, movieId: null, bookId: 'book-1', workKey: null, title: 'Dune', year: 1965 },
        { tmdbId: null, movieId: null, bookId: 'book-2', workKey: null, title: 'Dune', year: 2021 },
      ],
    });
    expect(store.state.books).toHaveLength(2);
    expect(store.state.links).toEqual([]);
  });

  it('finds the author by provider key before any name', async () => {
    // #643 review: findAuthorByKey exists but is never used — the key is
    // the provider's own identity and outranks the name; the tracked
    // author here carries a name no lookup would connect it to.
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'J. R. Tolkien', key: '/authors/OL2A' }],
    });
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () =>
        record({
          title: 'The Hobbit',
          publishDate: '1937',
          isbn13: ['9780345339683'],
          workKey: '/works/OL2W',
          editionKey: '/works/OL2W/ED1',
          authors: [{ authorKey: '/authors/OL2A' }],
        }),
      ),
      getWork: vi.fn(async () =>
        work({ workKey: '/works/OL2W', title: 'The Hobbit', firstPublishYear: 1937 }),
      ),
      getAuthor: vi.fn(async () => ({
        authorKey: '/authors/OL2A',
        name: 'J.R.R. Tolkien',
        personalName: null,
        alternateNames: [],
        birthDate: null,
        deathDate: null,
        works: [],
      })),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'The Hobbit.epub',
        absolutePath: `${ROOT}/The Hobbit.epub`,
        file: details({ isbn13: '9780345339683' }),
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    // The keyed author carries the book — no second author under the
    // resolved name, and no name lookup at all.
    expect(store.state.authors).toHaveLength(1);
    expect(store.state.books[0]).toMatchObject({
      authorId: 'author-1',
      title: 'The Hobbit',
      year: 1937,
      workKey: '/works/OL2W',
    });
    expect(store.state.calls.some((call) => call.startsWith('findAuthorByName'))).toBe(false);
  });

  it('reads "Tolkien, J.R.R." and "J.R.R. Tolkien" as one author', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'J.R.R. Tolkien', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'The Hobbit', year: 1937, workKey: null },
      ],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'The Hobbit.epub',
        absolutePath: `${ROOT}/The Hobbit.epub`,
        sidecar: details({ title: 'The Hobbit', authors: ['Tolkien, J.R.R.'] }),
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    // The fold found the tracked author — no second Tolkien was made.
    expect(store.state.authors).toHaveLength(1);
    expect(store.state.calls.some((call) => call.startsWith('createAuthor'))).toBe(false);
  });

  it('keeps a folded tie null — two rows that read alike are not one', async () => {
    const store = fakeStore({
      authors: [
        { id: 'author-1', name: 'J.R.R. Tolkien', key: null },
        { id: 'author-2', name: 'J. R. R. Tolkien', key: null },
      ],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: 'The Hobbit.epub',
        absolutePath: `${ROOT}/The Hobbit.epub`,
        sidecar: details({ title: 'The Hobbit', authors: ['Tolkien, J.R.R.'] }),
      }),
    );
    // The fold cannot pick between the two rows: no author is found, none
    // is made, and the file is recorded, not guessed (#640's rule).
    expect(store.state.authors).toHaveLength(2);
    expect(store.state.calls.some((call) => call.startsWith('createAuthor'))).toBe(false);
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
  });
});

describe('identifyBookFile — #643 review: the created book carries the work year', () => {
  it('creates the book with the work year, never the edition year', async () => {
    // #643 review: a 2012 reprint does not make the book new.
    const store = fakeStore();
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () => record({ publishDate: '2012' })),
      getWork: vi.fn(async () => work({ firstPublishYear: 1965 })),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    expect(store.state.books[0]).toMatchObject({ year: 1965 });
  });

  it('leaves the year null when the work says nothing', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () => record({ publishDate: '2012' })),
      getWork: vi.fn(async () => null),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    // Neither the edition's year nor the file's claim lands.
    expect(store.state.books[0]).toMatchObject({ year: null });
  });

  it('asks nothing of the work a record does not name', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () =>
        record({ workKey: null, editionKey: '/works/OLX/EDX' }),
      ),
      getWork: vi.fn(async () => work()),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    expect(provider.getWork).not.toHaveBeenCalled();
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: true });
    expect(store.state.books[0]).toMatchObject({ year: null, workKey: null });
  });

  it('waits when the work lookup cannot happen', async () => {
    const store = fakeStore();
    const provider = fakeProvider({
      getEditionByIsbn: vi.fn(async () => record()),
      getWork: vi.fn(async () => {
        throw new BooksMetadataError('unreachable');
      }),
    });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({ file: details({ isbn13: '9780441013593' }) }),
    );
    expect(outcome).toEqual({ outcome: 'waiting', reason: 'unreachable' });
    expect(store.state.books).toHaveLength(0);
    expect(store.state.calls.some((call) => call.startsWith('createBook'))).toBe(false);
  });
});

describe('identifyBookFile — #643 review: the PDF path gets its turn', () => {
  const PDF_DUNE_PATH = 'Frank Herbert/Dune (1965)/Dune - Frank Herbert.pdf';

  it('retries a PDF the authoring tool misnamed with the path identity', async () => {
    // #643 review: "dune_final" by "Administrator" is the authoring tool's
    // name, not the publisher's — but the path names the book, and a PDF
    // beside Dune.epub in the same folder is that book's other format.
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Frank Herbert', key: null }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Dune', year: 1965, workKey: null }],
    });
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: PDF_DUNE_PATH,
        absolutePath: `${ROOT}/${PDF_DUNE_PATH}`,
        file: details({ title: 'dune_final', authors: ['Administrator'], source: 'pdf' }),
      }),
    );
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-1', created: false });
    // The first pass searched with the misnamed claims; the retry settled
    // on the tracked book before any second search ran.
    expect(provider.searchBooks).toHaveBeenCalledTimes(1);
    expect(provider.searchBooks).toHaveBeenCalledWith('title:"dune_final" author:"Administrator"');
  });

  it('lets a waiting retry stand, so the file waits for the next run', async () => {
    let searches = 0;
    const store = fakeStore();
    const searchBooks = vi.fn(async (): Promise<BookMetadataSearchHit[]> => {
      searches += 1;
      if (searches === 1) {
        return [];
      }
      throw new BooksMetadataError('unreachable');
    });
    const provider = fakeProvider({ searchBooks });
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: PDF_DUNE_PATH,
        absolutePath: `${ROOT}/${PDF_DUNE_PATH}`,
        file: details({ title: 'dune_final', authors: ['Administrator'], source: 'pdf' }),
      }),
    );
    // The retry waited on the provider, and so the file waits (#707 second
    // review, point 3): recording the first pass's no_clear_match would
    // settle the file for good — later runs never look at it again — while
    // the path's turn was only cut short by an outage. The file keeps
    // waiting, and the next run gives the path its turn.
    expect(outcome).toEqual({ outcome: 'waiting', reason: 'unreachable' });
    expect(searches).toBe(2);
  });

  it('does not retry when a sidecar spoke, even for a PDF', async () => {
    const store = fakeStore();
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        filePath: PDF_DUNE_PATH,
        absolutePath: `${ROOT}/${PDF_DUNE_PATH}`,
        sidecar: details({ title: 'dune_final', authors: ['Administrator'] }),
        file: details({ title: 'dune_final', authors: ['Administrator'], source: 'pdf' }),
      }),
    );
    // The sidecar spoke and named nothing matchable — the file is
    // recorded with that answer; the path never gets a second turn.
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
    expect(provider.searchBooks).toHaveBeenCalledTimes(1);
  });

  it('does not retry a file that is not a PDF', async () => {
    const store = fakeStore();
    const provider = fakeProvider();
    const outcome = await identifyBookFile(
      depsFor(store, provider),
      evidence({
        file: details({ title: 'dune_final', authors: ['Administrator'], source: 'opf' }),
      }),
    );
    expect(outcome).toEqual({ outcome: 'unidentified', reason: 'no_clear_match', candidates: [] });
    expect(provider.searchBooks).toHaveBeenCalledTimes(1);
  });
});
describe('identifyBookFile — classics with several entries and an edition year in the file', () => {
  const PRIDE = { title: 'Pride and Prejudice', authorNames: ['Jane Austen'] };
  const pride = (folder: string): BookFileEvidence =>
    evidence({
      filePath: `Jane Austen/${folder}/pride.epub`,
      absolutePath: `${ROOT}/Jane Austen/${folder}/pride.epub`,
      file: details({ title: PRIDE.title, authors: PRIDE.authorNames, year: 2003 }),
    });
  // What OpenLibrary answers (2027-01-01), shortened.
  const HITS = [
    hit({ ...PRIDE, workKey: '/w-small', firstPublishYear: 1813, editionCount: 132 }),
    hit({ ...PRIDE, workKey: '/w-main', firstPublishYear: 1813, editionCount: 4051 }),
    hit({ ...PRIDE, workKey: '/w-2003a', firstPublishYear: 2003, editionCount: 9 }),
    hit({ ...PRIDE, workKey: '/w-2003b', firstPublishYear: 2003, editionCount: 2 }),
  ];
  const identify = (
    store: ReturnType<typeof fakeStore>,
    hits: BookMetadataSearchHit[],
    folder: string,
  ) =>
    identifyBookFile(
      depsFor(store, fakeProvider({ searchBooks: vi.fn(async () => hits) })),
      pride(folder),
    );

  it('takes the year of the folder before the one inside the EPUB', async () => {
    const store = fakeStore();
    const hits = HITS.filter((entry) => entry.workKey !== '/w-small');
    const outcome = await identify(store, hits, 'Pride and Prejudice (1813)');
    expect(outcome).toMatchObject({ outcome: 'linked', created: true });
    expect(store.state.books[0]).toMatchObject({ year: 1813, workKey: '/w-main' });
  });

  it('breaks a tie between tracked books with the year of the folder', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Jane Austen', key: null }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: PRIDE.title, year: 2003, workKey: null },
        { id: 'book-2', authorId: 'author-1', title: PRIDE.title, year: 1813, workKey: null },
      ],
    });
    const outcome = await identify(store, [], 'Pride and Prejudice (1813)');
    expect(outcome).toEqual({ outcome: 'linked', bookId: 'book-2', created: false });
  });

  it('takes the entry with the most editions when several share the year', async () => {
    const store = fakeStore();
    const outcome = await identify(store, HITS, 'Pride and Prejudice (1813)');
    expect(outcome).toMatchObject({ outcome: 'linked', created: true });
    expect(store.state.books[0]).toMatchObject({ year: 1813, workKey: '/w-main' });
  });

  it('does not take the largest of the stray entries of an edition year', async () => {
    const store = fakeStore();
    const outcome = await identify(store, HITS, 'Pride and Prejudice');
    expect(outcome).toMatchObject({ outcome: 'unidentified', reason: 'no_clear_match' });
    expect(store.state.books).toHaveLength(0);
  });

  it.each([7, undefined])('leaves entries with equal edition counts (%s) to a person', async (n) => {
    const store = fakeStore();
    const hits = [
      hit({ ...PRIDE, workKey: '/w1', firstPublishYear: 1813, editionCount: n }),
      hit({ ...PRIDE, workKey: '/w2', firstPublishYear: 1813, editionCount: n }),
    ];
    const outcome = await identify(store, hits, 'Pride and Prejudice (1813)');
    expect(outcome).toMatchObject({ outcome: 'unidentified', reason: 'no_clear_match' });
  });
});
