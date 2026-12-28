import { describe, expect, it, vi } from 'vitest';
import { linkImportedBookFile } from './link.js';
import type { BookEditionFileLinkWrite, BookRow, BooksImportStore } from './store.js';

/**
 * The import-time book link (#639): the engine's book match minus the
 * create. The fakes fail loudly on the methods the link must never call —
 * a created author or book is the bug these tests exist to prevent.
 */

interface FakeState {
  authors: Array<{ id: string; name: string }>;
  books: BookRow[];
  links: BookEditionFileLinkWrite[];
}

function book(id: string, authorId: string, title: string, year: number | null): BookRow {
  return { id, authorId, title, year };
}

function never(): never {
  throw new Error('the link step must never call this');
}

function fakeStore(state: Partial<FakeState> = {}): BooksImportStore & { state: FakeState } {
  const full: FakeState = { authors: [], books: [], links: [], ...state };
  const store: BooksImportStore & { state: FakeState } = {
    state: full,
    listBookItems: vi.fn(() => never()),
    findAuthorByName: vi.fn(async (name: string) => {
      const match = full.authors.find((author) => author.name === name);
      return match === undefined ? null : { id: match.id, name: match.name };
    }),
    createAuthor: vi.fn(() => never()),
    findBookRefsByIsbn: vi.fn(() => never()),
    findBooksByTitle: vi.fn(async (authorId: string, title: string) =>
      full.books.filter((row) => row.authorId === authorId && row.title === title),
    ),
    createBook: vi.fn(() => never()),
    upsertEdition: vi.fn(() => never()),
    linkEditionFile: vi.fn(async (write: BookEditionFileLinkWrite) => {
      full.links.push(write);
      return true;
    }),
    findEditionByMediaItem: vi.fn(() => never()),
    countEditionsForBook: vi.fn(() => never()),
    deleteBook: vi.fn(() => never()),
    deleteSupersededEditionShells: vi.fn(() => never()),
  };
  return store;
}

function linkInput(overrides: Partial<Parameters<typeof linkImportedBookFile>[1]> = {}) {
  return {
    libraryFileId: 'lf-1',
    filePath: '/library/Author/Book Title/Book Title.epub',
    releasePath: '/dl/Author - Book Title.epub',
    author: 'Author',
    title: 'Book Title' as string | null,
    bookYear: null as number | null,
    bookId: null as string | null,
    ...overrides,
  };
}

describe('linkImportedBookFile — identity', () => {
  it('links the book the grab recorded without a lookup', async () => {
    const store = fakeStore();

    const linked = await linkImportedBookFile(store, linkInput({ bookId: 'book-9' }));

    expect(linked).toBe(true);
    expect(store.findAuthorByName).not.toHaveBeenCalled();
    expect(store.state.links).toHaveLength(1);
    expect(store.state.links[0]).toMatchObject({ bookId: 'book-9', libraryFileId: 'lf-1' });
  });

  it('matches the tracked book by author and title', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Author' }],
      books: [book('book-1', 'author-1', 'Book Title', 2020)],
    });

    const linked = await linkImportedBookFile(store, linkInput());

    expect(linked).toBe(true);
    expect(store.findAuthorByName).toHaveBeenCalledWith('Author');
    expect(store.findBooksByTitle).toHaveBeenCalledWith('author-1', 'Book Title');
    expect(store.state.links[0]).toMatchObject({ bookId: 'book-1', libraryFileId: 'lf-1' });
  });

  it('breaks a same-title tie with the known year', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Author' }],
      books: [
        book('book-2015', 'author-1', 'Book Title', 2015),
        book('book-2020', 'author-1', 'Book Title', 2020),
      ],
    });

    const linked = await linkImportedBookFile(store, linkInput({ bookYear: 2020 }));

    expect(linked).toBe(true);
    expect(store.state.links[0]).toMatchObject({ bookId: 'book-2020' });
  });

  it('keeps a tie the year cannot break (an unknown year resolves nothing)', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Author' }],
      books: [
        book('book-2015', 'author-1', 'Book Title', 2015),
        book('book-2020', 'author-1', 'Book Title', 2020),
      ],
    });

    const linked = await linkImportedBookFile(store, linkInput());

    expect(linked).toBe(false);
    expect(store.state.links).toEqual([]);
  });

  it('stays unmatched when the release name carries no title', async () => {
    const store = fakeStore({
      authors: [{ id: 'author-1', name: 'Author' }],
      books: [book('book-1', 'author-1', 'Book Title', 2020)],
    });

    const linked = await linkImportedBookFile(store, linkInput({ title: null }));

    expect(linked).toBe(false);
    expect(store.findAuthorByName).not.toHaveBeenCalled();
    expect(store.state.links).toEqual([]);
  });

  it('stays unmatched when the author is not tracked', async () => {
    const store = fakeStore();

    const linked = await linkImportedBookFile(store, linkInput());

    expect(linked).toBe(false);
    expect(store.findAuthorByName).toHaveBeenCalledWith('Author');
    expect(store.findBooksByTitle).not.toHaveBeenCalled();
    expect(store.state.links).toEqual([]);
  });

  it('stays unmatched when nothing tracked carries the title', async () => {
    const store = fakeStore({ authors: [{ id: 'author-1', name: 'Author' }] });

    const linked = await linkImportedBookFile(store, linkInput());

    expect(linked).toBe(false);
    expect(store.findBooksByTitle).toHaveBeenCalledWith('author-1', 'Book Title');
    expect(store.state.links).toEqual([]);
  });
});

describe('linkImportedBookFile — files', () => {
  it('grades the format and quality from the release name', async () => {
    const store = fakeStore();

    const linked = await linkImportedBookFile(
      store,
      linkInput({ bookId: 'book-1', releasePath: '/dl/Author - Book Title.mobi' }),
    );

    expect(linked).toBe(true);
    expect(store.state.links[0]).toMatchObject({
      format: 'mobi',
      quality: { format: 'mobi', gradedFrom: 'filename' },
    });
    expect(store.state.links[0]?.addedAt).toBeInstanceOf(Date);
  });

  it('grades nothing from an extension outside the catalog', async () => {
    const store = fakeStore();

    const linked = await linkImportedBookFile(
      store,
      linkInput({ bookId: 'book-1', releasePath: '/dl/Author - Book Title.fb2' }),
    );

    expect(linked).toBe(true);
    // fb2 stays a free-text format token (#45) — ungraded, never guessed.
    expect(store.state.links[0]).toMatchObject({ format: 'fb2', quality: null });
  });

  it('keeps one file owning one edition row', async () => {
    const store = fakeStore();

    await linkImportedBookFile(store, linkInput({ bookId: 'book-1' }));

    expect(store.state.links).toHaveLength(1);
    expect(store.state.links[0]).toMatchObject({
      libraryFileId: 'lf-1',
      filePath: '/library/Author/Book Title/Book Title.epub',
    });
  });
});