import { describe, expect, it, vi } from 'vitest';
import type { BookEditionMetadata } from '@mediarr/shared';
import { runBooksMetadataRefresh } from './refresh.js';
import { BooksMetadataError, type BooksMetadataProvider } from './types.js';
import type {
  BooksRefreshRow,
  BooksRefreshStore,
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

interface FakeState {
  editions: BooksRefreshRow[];
  updates: Array<{ editionId: string; editionKey: string; values: EditionPublishDateValues }>;
}

function fakeStore(state: Partial<FakeState> = {}): BooksRefreshStore & { state: FakeState } {
  const full: FakeState = { editions: [], updates: [], ...state };
  const store: BooksRefreshStore & { state: FakeState } = {
    state: full,
    listEditionsWithKey: vi.fn(async () => full.editions),
    updateEditionPublishDate: vi.fn(
      async (editionId: string, editionKey: string, values: EditionPublishDateValues) => {
        full.updates.push({ editionId, editionKey, values });
        return true;
      },
    ),
  };
  return store;
}

function editionRow(overrides: Partial<BooksRefreshRow> = {}): BooksRefreshRow {
  return { id: 'edition-1', editionKey: 'OL12345M', ...overrides };
}

function fakeProvider(getEdition: BooksMetadataProvider['getEdition']): BooksMetadataProvider {
  return {
    searchBooks: vi.fn().mockResolvedValue([]),
    getAuthor: vi.fn().mockResolvedValue(null),
    getWork: vi.fn().mockResolvedValue(null),
    getEdition,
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