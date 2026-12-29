import { describe, expect, it, vi } from 'vitest';
import type { BookEditionMetadata } from '@mediarr/shared';
import { runBooksMetadataRefresh } from './refresh.js';
import { BooksMetadataError, type BooksMetadataProvider } from './types.js';
import type {
  BooksIsbnRefreshRow,
  BooksRefreshRow,
  BooksRefreshStore,
  BooksWorkRefreshRow,
  EditionIsbnMatchValues,
  EditionPublishDateValues,
} from './refresh-store.js';

function meta(overrides: Partial<BookEditionMetadata> = {}): BookEditionMetadata {
  return {
    editionKey: 'OL12345M',
    title: 'Moby-Dick',
    publishDate: '2012-05-01',
    publishers: ['Penguin Classics'],
    isbn10: [],
    isbn13: ['9780141439518'],
    coverImageUrl: null,
    workKey: 'OL62426553W',
    authors: [{ authorKey: 'OL23919A' }],
    ...overrides,
  };
}

/**
 * The edition list `getWorkEditions` answers with (#596 review): the work's
 * editions as the /works/{key}/editions.json endpoint carries them — the
 * free-form publish dates OpenLibrary stores, which the refresh parses and
 * picks among.
 */
function workEditions(...publishDates: Array<string | null>): BookEditionMetadata[] {
  return publishDates.map((publishDate, index) =>
    meta({ editionKey: `OL${index + 1}M`, publishDate }),
  );
}

interface FakeState {
  /** Editions with an OpenLibrary key — the case the sweep always saw. */
  editions: BooksRefreshRow[];
  /** Editions the library knows only by ISBN (#596 review, case a). */
  isbnEditions: BooksIsbnRefreshRow[];
  /**
   * Tracked books without edition rows — what `add_book` creates, the
   * usual case for a not-out-yet book (#596 review, case b).
   */
  workBooks: BooksWorkRefreshRow[];
  updates: Array<{ editionId: string; editionKey: string; values: EditionPublishDateValues }>;
  isbnUpdates: Array<{ editionId: string; isbn: string; values: EditionIsbnMatchValues }>;
  bookUpdates: Array<{ bookId: string; workKey: string; values: EditionPublishDateValues }>;
}

function fakeStore(state: Partial<FakeState> = {}): BooksRefreshStore & { state: FakeState } {
  const full: FakeState = {
    editions: [],
    isbnEditions: [],
    workBooks: [],
    updates: [],
    isbnUpdates: [],
    bookUpdates: [],
    ...state,
  };
  const store: BooksRefreshStore & { state: FakeState } = {
    state: full,
    listEditionsWithKey: vi.fn(async () => full.editions),
    listEditionsWithoutKeyButWithIsbn: vi.fn(async () => full.isbnEditions),
    listBooksWithoutEditions: vi.fn(async () => full.workBooks),
    updateEditionPublishDate: vi.fn(
      async (editionId: string, editionKey: string, values: EditionPublishDateValues) => {
        full.updates.push({ editionId, editionKey, values });
        return true;
      },
    ),
    updateEditionByIsbnMatch: vi.fn(
      async (editionId: string, isbn: string, values: EditionIsbnMatchValues) => {
        full.isbnUpdates.push({ editionId, isbn, values });
        return true;
      },
    ),
    updateBookPublishDate: vi.fn(
      async (bookId: string, workKey: string, values: EditionPublishDateValues) => {
        full.bookUpdates.push({ bookId, workKey, values });
        return true;
      },
    ),
  };
  return store;
}

function editionRow(overrides: Partial<BooksRefreshRow> = {}): BooksRefreshRow {
  return { id: 'edition-1', editionKey: 'OL12345M', ...overrides };
}

/** An imported edition: an ISBN the library holds, no key (nothing writes it). */
function isbnRow(overrides: Partial<BooksIsbnRefreshRow> = {}): BooksIsbnRefreshRow {
  return { id: 'edition-9', isbn10: null, isbn13: '9780141439518', ...overrides };
}

/** A tracked book `add_book` created: a work key, no edition rows. */
function workRow(overrides: Partial<BooksWorkRefreshRow> = {}): BooksWorkRefreshRow {
  return { id: 'book-1', workKey: 'OL62426553W', ...overrides };
}

function fakeProvider(
  getEdition: BooksMetadataProvider['getEdition'],
  overrides: Partial<
    Pick<BooksMetadataProvider, 'getEditionByIsbn' | 'getWorkEditions'>
  > = {},
): BooksMetadataProvider {
  return {
    searchBooks: vi.fn().mockResolvedValue([]),
    getAuthor: vi.fn().mockResolvedValue(null),
    getWork: vi.fn().mockResolvedValue(null),
    getWorkEditions: vi.fn().mockResolvedValue([]),
    getEdition,
    getEditionByIsbn: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

describe('runBooksMetadataRefresh — publish dates (#596)', () => {
  it('stores a day-precision date as the day and records its precision', async () => {
    const store = fakeStore({ editions: [editionRow()] });
    const summary = await runBooksMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.state.updates).toEqual([
      {
        editionId: 'edition-1',
        editionKey: 'OL12345M',
        values: { publishDate: '2012-05-01', publishPrecision: 'day' },
      },
    ]);
    expect(summary).toEqual({
      editionsScanned: 1,
      editionsRefreshed: 1,
      editionsFailed: 0,
      editionsUpdated: 1,
      booksScanned: 0,
      booksRefreshed: 0,
      booksFailed: 0,
      booksUpdated: 0,
    });
  });

  it('keeps a year-only date as a placeholder with its precision', async () => {
    // The data check (#596) found OpenLibrary editions stored as bare
    // years; the calendar leaves those out, and the precision says why.
    const store = fakeStore({ editions: [editionRow()] });
    await runBooksMetadataRefresh(
      store,
      fakeProvider(async () => meta({ publishDate: '2012' })),
    );

    expect(store.state.updates[0]?.values).toEqual({
      publishDate: '2012-01-01',
      publishPrecision: 'year',
    });
  });

  it('parses the named formats OpenLibrary stores ("April 18, 2010")', async () => {
    const store = fakeStore({ editions: [editionRow()] });
    await runBooksMetadataRefresh(
      store,
      fakeProvider(async () => meta({ publishDate: 'April 18, 2010' })),
    );

    expect(store.state.updates[0]?.values).toEqual({
      publishDate: '2010-04-18',
      publishPrecision: 'day',
    });
  });

  it('writes the null pair when OpenLibrary reports no date — null is an answer', async () => {
    const store = fakeStore({ editions: [editionRow()] });
    const summary = await runBooksMetadataRefresh(
      store,
      fakeProvider(async () => meta({ publishDate: null })),
    );

    expect(store.state.updates[0]?.values).toEqual({ publishDate: null, publishPrecision: null });
    expect(summary.editionsUpdated).toBe(1);
  });

  it('follows a moved publish date on the next run', async () => {
    const store = fakeStore({ editions: [editionRow()] });
    await runBooksMetadataRefresh(
      store,
      fakeProvider(async () => meta({ publishDate: '2026-12-09' })),
    );
    await runBooksMetadataRefresh(
      store,
      fakeProvider(async () => meta({ publishDate: '2027-01-05' })),
    );

    expect(store.state.updates.map((update) => update.values.publishDate)).toEqual([
      '2026-12-09',
      '2027-01-05',
    ]);
  });
});

describe('runBooksMetadataRefresh — failure isolation', () => {
  it('counts an edition the provider no longer knows as failed, never writes it', async () => {
    const store = fakeStore({ editions: [editionRow()] });
    const summary = await runBooksMetadataRefresh(store, fakeProvider(async () => null));

    expect(summary.editionsFailed).toBe(1);
    expect(summary.editionsRefreshed).toBe(0);
    expect(store.state.updates).toEqual([]);
  });

  it('keeps sweeping after one edition hits a provider error', async () => {
    const store = fakeStore({
      editions: [editionRow({ id: 'edition-1' }), editionRow({ id: 'edition-2', editionKey: 'OL9M' })],
    });
    const getEdition = vi.fn(async (editionKey: string) => {
      if (editionKey === 'OL12345M') throw new BooksMetadataError('upstream');
      return meta({ editionKey: 'OL9M', publishDate: '1998-09-01' });
    });
    const summary = await runBooksMetadataRefresh(store, fakeProvider(getEdition));

    expect(summary.editionsFailed).toBe(1);
    expect(summary.editionsRefreshed).toBe(1);
    expect(store.state.updates.map((update) => update.editionId)).toEqual(['edition-2']);
  });

  it('fails the job loudly on anything that is not a provider error', async () => {
    const store = fakeStore({ editions: [editionRow()] });
    await expect(
      runBooksMetadataRefresh(store, fakeProvider(async () => {
        throw new Error('bug');
      })),
    ).rejects.toThrow('bug');
  });

  it('does not count a write the store declined because the edition was re-matched', async () => {
    const store = fakeStore({ editions: [editionRow()] });
    store.updateEditionPublishDate = vi.fn(async () => false);
    const summary = await runBooksMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.updateEditionPublishDate).toHaveBeenCalledWith(
      'edition-1',
      'OL12345M',
      expect.anything(),
    );
    expect(summary).toMatchObject({ editionsRefreshed: 1, editionsUpdated: 0 });
  });
});

describe("runBooksMetadataRefresh — the review's two dateless cases (#596)", () => {
  // The review (#596) found books never get a date: the sweep only looked
  // at editions with an `edition_key`, and nothing writes that column. The
  // two rows the library really holds are an imported edition (an ISBN, no
  // key) and a tracked book `add_book` created (a work key, no editions).
  // Both are tested from the shape those writers produce.

  it('looks an ISBN-only edition up by its ISBN and stores the key it finds with the date', async () => {
    // The /isbn/ endpoint answers with the edition's own record; the key it
    // carries is stored with the date, so later runs fetch by key.
    const store = fakeStore({ isbnEditions: [isbnRow()] });
    const getEditionByIsbn = vi.fn(
      async () => meta({ editionKey: 'OL98765M', publishDate: '2016-03-15' }),
    );
    const summary = await runBooksMetadataRefresh(
      store,
      fakeProvider(async () => null, { getEditionByIsbn }),
    );

    expect(getEditionByIsbn).toHaveBeenCalledWith('9780141439518');
    expect(store.state.isbnUpdates).toEqual([
      {
        editionId: 'edition-9',
        isbn: '9780141439518',
        values: {
          editionKey: 'OL98765M',
          publishDate: '2016-03-15',
          publishPrecision: 'day',
        },
      },
    ]);
    expect(summary).toMatchObject({ editionsScanned: 1, editionsRefreshed: 1, editionsUpdated: 1 });
  });

  it('falls back to the ISBN-10 for an edition that carries only it', async () => {
    const store = fakeStore({ isbnEditions: [isbnRow({ isbn10: '1439518', isbn13: null })] });
    const getEditionByIsbn = vi.fn(async () => meta());
    await runBooksMetadataRefresh(store, fakeProvider(async () => null, { getEditionByIsbn }));

    expect(getEditionByIsbn).toHaveBeenCalledWith('1439518');
  });

  it('counts an ISBN edition the provider has no answer for as failed, never writes it', async () => {
    const store = fakeStore({ isbnEditions: [isbnRow()] });
    const summary = await runBooksMetadataRefresh(
      store,
      fakeProvider(async () => null, { getEditionByIsbn: vi.fn(async () => null) }),
    );

    expect(summary.editionsFailed).toBe(1);
    expect(store.state.isbnUpdates).toEqual([]);
  });

  it('takes a tracked book without editions its date from its work\'s editions', async () => {
    // `add_book` writes a work key and no edition rows — the usual case for
    // a not-out-yet book. The work's own first_publish_date is empty for
    // nearly every work (#596 data check), so the date comes from the
    // work's editions (#596 review): the owner's run found the book's only
    // edition coming out in six days.
    const store = fakeStore({ workBooks: [workRow()] });
    const getWorkEditions = vi.fn(async () => workEditions('2027-06-01'));
    const summary = await runBooksMetadataRefresh(
      store,
      fakeProvider(async () => null, { getWorkEditions }),
    );

    expect(getWorkEditions).toHaveBeenCalledWith('OL62426553W');
    expect(store.state.bookUpdates).toEqual([
      {
        bookId: 'book-1',
        workKey: 'OL62426553W',
        values: { publishDate: '2027-06-01', publishPrecision: 'day' },
      },
    ]);
    expect(summary).toMatchObject({ booksScanned: 1, booksRefreshed: 1, booksUpdated: 1 });
  });

  it('counts a work the provider no longer knows as a failed book, never writes it', async () => {
    // The editions endpoint answers a work OpenLibrary dropped with
    // not_found — a provider failure like any other, and the stored date
    // stays.
    const store = fakeStore({ workBooks: [workRow()] });
    const summary = await runBooksMetadataRefresh(
      store,
      fakeProvider(async () => null, {
        getWorkEditions: vi.fn(async () => {
          throw new BooksMetadataError('not_found');
        }),
      }),
    );

    expect(summary.booksFailed).toBe(1);
    expect(store.state.bookUpdates).toEqual([]);
  });

  it('covers all three cases in one run, from what the import and add_book write', async () => {
    // The three lists are disjoint, so one sweep reaches every row the
    // library holds without asking the provider twice for the same title.
    const store = fakeStore({
      editions: [editionRow()],
      isbnEditions: [isbnRow()],
      workBooks: [workRow()],
    });
    const summary = await runBooksMetadataRefresh(
      store,
      fakeProvider(async () => meta({ publishDate: '2012-05-01' }), {
        getEditionByIsbn: vi.fn(
          async () => meta({ editionKey: 'OL7M', publishDate: '2016-03-15' }),
        ),
        getWorkEditions: vi.fn(async () => workEditions('1851-10-18')),
      }),
    );

    expect(store.state.updates).toHaveLength(1);
    expect(store.state.isbnUpdates).toHaveLength(1);
    expect(store.state.bookUpdates).toHaveLength(1);
    // Two edition rows are in scope — the keyed one and the ISBN-only one —
    // plus the one tracked book.
    expect(summary).toMatchObject({
      editionsScanned: 2,
      editionsUpdated: 2,
      booksScanned: 1,
      booksUpdated: 1,
    });
  });
});

describe("runBooksMetadataRefresh — the work-editions date rule (#596 review)", () => {
  // The review's pick for a book without editions: the earliest FULL date
  // among the work's editions — but a year- or month-precision edition
  // earlier than that one means the book came out before, so that one is
  // stored with its precision, and a reprint of an old book is not shown
  // as new.
  /** Runs one tracked book and answers the date values the run wrote. */
  async function trackedBookDate(publishDates: Array<string | null>) {
    const store = fakeStore({ workBooks: [workRow()] });
    await runBooksMetadataRefresh(
      store,
      fakeProvider(async () => null, {
        getWorkEditions: vi.fn(async () => workEditions(...publishDates)),
      }),
    );
    return store.state.bookUpdates[0]?.values;
  }

  it('takes the earliest full date among the work\'s editions', async () => {
    await expect(trackedBookDate(['2016-05-01', '1998-03-02', '2020-01-01'])).resolves.toEqual({
      publishDate: '1998-03-02',
      publishPrecision: 'day',
    });
  });

  it('stores an earlier year-or-month date with its precision — a reprint of an old book is not shown as new', async () => {
    // The earliest full date says the book came out then; a partial
    // earlier than that says it came out BEFORE — the full date is a
    // reprint's, and the partial is the honest one.
    await expect(trackedBookDate(['2027-06-01', '1998'])).resolves.toEqual({
      publishDate: '1998-01-01',
      publishPrecision: 'year',
    });
    await expect(trackedBookDate(['2027-06-01', 'March 1998'])).resolves.toEqual({
      publishDate: '1998-03-01',
      publishPrecision: 'month',
    });
  });

  it('keeps the full date when the partial is not earlier than it', async () => {
    await expect(trackedBookDate(['1998-05-05', '2010'])).resolves.toEqual({
      publishDate: '1998-05-05',
      publishPrecision: 'day',
    });
  });

  it('does not let a partial that only ties the full date replace it', async () => {
    // "1851" stores as 1851-01-01 — not EARLIER than the full 1851-01-01;
    // the full, more precise date wins.
    await expect(trackedBookDate(['1851-01-01', '1851'])).resolves.toEqual({
      publishDate: '1851-01-01',
      publishPrecision: 'day',
    });
  });

  it('keeps the earliest partial when the work lists no full date', async () => {
    await expect(trackedBookDate(['2027', 'June 1963'])).resolves.toEqual({
      publishDate: '1963-06-01',
      publishPrecision: 'month',
    });
  });

  it('writes the null pair when no edition carries a parseable date', async () => {
    // Null is an answer, not a failure: a successful run writes it, and
    // the dateless book stays out of the calendar rather than landing on
    // a guessed day.
    await expect(trackedBookDate([null, 'not a date'])).resolves.toEqual({
      publishDate: null,
      publishPrecision: null,
    });
    // An empty edition list is an answer too.
    await expect(trackedBookDate([])).resolves.toEqual({
      publishDate: null,
      publishPrecision: null,
    });
  });
});

describe("runBooksMetadataRefresh — the review's run-shape rules (#596)", () => {
  it('forwards the daily cutoff to all three lists', async () => {
    // The daily scope (#596 review): the cutoff narrows every list to the
    // titles worth a daily look — dateless, or dated on/after the cutoff.
    const store = fakeStore();
    await runBooksMetadataRefresh(store, fakeProvider(async () => meta()), {
      cutoffDay: '2026-12-01',
    });

    expect(store.listEditionsWithKey).toHaveBeenCalledWith('2026-12-01');
    expect(store.listEditionsWithoutKeyButWithIsbn).toHaveBeenCalledWith('2026-12-01');
    expect(store.listBooksWithoutEditions).toHaveBeenCalledWith('2026-12-01');
  });

  it('asks for every title when there is no cutoff — the full sweep', async () => {
    const store = fakeStore();
    await runBooksMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.listEditionsWithKey).toHaveBeenCalledWith(undefined);
    expect(store.listEditionsWithoutKeyButWithIsbn).toHaveBeenCalledWith(undefined);
    expect(store.listBooksWithoutEditions).toHaveBeenCalledWith(undefined);
  });

  it('stops the run after three provider-down answers in a row, skipping the rest', async () => {
    // The identify job's #687 rule: while the provider cannot be reached,
    // every further title would fail the same way. The rest wait for the
    // next run.
    const store = fakeStore({
      editions: [
        editionRow({ id: 'e1', editionKey: 'OL1M' }),
        editionRow({ id: 'e2', editionKey: 'OL2M' }),
        editionRow({ id: 'e3', editionKey: 'OL3M' }),
        editionRow({ id: 'e4', editionKey: 'OL4M' }),
      ],
    });
    const getEdition = vi.fn(async (editionKey: string) => {
      if (editionKey !== 'OL4M') throw new BooksMetadataError('unreachable');
      return meta({ editionKey: 'OL4M', publishDate: '2020-01-01' });
    });
    const summary = await runBooksMetadataRefresh(store, fakeProvider(getEdition));

    expect(getEdition).toHaveBeenCalledTimes(3);
    expect(summary.editionsScanned).toBe(3);
    expect(summary.endedReason).toBe('unreachable');
    expect(store.state.updates).toEqual([]);
  });

  it('does not stop on a per-title reason even three times — only provider-down answers count', async () => {
    const store = fakeStore({
      editions: [
        editionRow({ id: 'e1', editionKey: 'OL1M' }),
        editionRow({ id: 'e2', editionKey: 'OL2M' }),
        editionRow({ id: 'e3', editionKey: 'OL3M' }),
      ],
    });
    const getEdition = vi.fn(async () => {
      throw new BooksMetadataError('not_found');
    });
    const summary = await runBooksMetadataRefresh(store, fakeProvider(getEdition));

    expect(getEdition).toHaveBeenCalledTimes(3);
    expect(summary.editionsFailed).toBe(3);
    expect(summary.endedReason).toBeUndefined();
  });

  it('stops between titles when the shutdown signal aborts, keeping a partial summary', async () => {
    // SIGTERM (#596 review): the run stops between two titles instead of
    // holding its worker through a whole sweep. The titles not asked keep
    // their dates.
    const store = fakeStore({
      editions: [
        editionRow({ id: 'e1', editionKey: 'OL1M' }),
        editionRow({ id: 'e2', editionKey: 'OL2M' }),
      ],
    });
    const controller = new AbortController();
    const getEdition = vi.fn(async (editionKey: string) => {
      if (editionKey === 'OL1M') {
        controller.abort(); // the shutdown lands during the first title
        return meta({ editionKey: 'OL1M', publishDate: '2020-01-01' });
      }
      return meta({ editionKey: 'OL2M', publishDate: '2021-01-01' });
    });
    const summary = await runBooksMetadataRefresh(store, fakeProvider(getEdition), {
      signal: controller.signal,
    });

    expect(getEdition).toHaveBeenCalledTimes(1);
    expect(summary.editionsScanned).toBe(1);
    expect(summary.editionsUpdated).toBe(1);
    expect(store.state.updates.map((update) => update.editionId)).toEqual(['e1']);
  });
});