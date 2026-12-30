import { describe, expect, it, vi } from 'vitest';
import {
  matchPlacedName,
  toPlacedName,
  type BookEditionMetadata,
  type BookFileQuality,
  type BookMetadataSearchHit,
} from '@mediarr/shared';
import { BooksMetadataError, type BooksMetadataProvider } from '../metadata/types.js';
import {
  identifyBookFile,
  type BookFileDetails,
  type BookFileEvidence,
  type BookIdentifyDeps,
} from './identify.js';
import type { BookIdentifyStore } from './identify-store.js';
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
      return placed.length === 1 ? (placed[0] ?? null) : null;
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