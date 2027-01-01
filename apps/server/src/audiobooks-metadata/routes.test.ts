import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AUDIOBOOK_SETTINGS,
  type AudiobookAuthorMetadata,
  type AudiobookBookMetadata,
  type AudiobookSettings,
} from '@mediarr/shared';
import {
  AudiobookMetadataError,
  type AudiobookMetadataProvider,
} from '@mediarr/module-audiobooks';
import { audiobookMetadataRoutes } from './routes.js';

const BOOK_ASIN = 'B08G9PRS1K';
const AUTHOR_ASIN = 'B00G0WYW92';

function bookMetadata(overrides: Partial<AudiobookBookMetadata> = {}): AudiobookBookMetadata {
  return {
    asin: BOOK_ASIN,
    title: 'Project Hail Mary',
    subtitle: null,
    description: null,
    authors: [],
    narrators: [],
    publisher: null,
    releaseDate: null,
    language: null,
    isbn: null,
    genres: [],
    tags: [],
    abridged: null,
    explicit: null,
    runtimeMinutes: null,
    series: [],
    coverImageUrl: null,
    ...overrides,
  };
}

function authorMetadata(overrides: Partial<AudiobookAuthorMetadata> = {}): AudiobookAuthorMetadata {
  return {
    asin: AUTHOR_ASIN,
    name: 'Andy Weir',
    biography: null,
    imageUrl: null,
    ...overrides,
  };
}

let server: Server | undefined;
afterEach(() => {
  server?.close();
});

async function mount(
  providerOverrides: Partial<AudiobookMetadataProvider> = {},
  stored?: AudiobookSettings,
) {
  const provider: AudiobookMetadataProvider = {
    searchBooks: vi.fn(async () => []),
    getBook: vi.fn(async () => bookMetadata()),
    getChapters: vi.fn(async () => []),
    searchAuthors: vi.fn(async () => []),
    getAuthor: vi.fn(async () => authorMetadata()),
    ...providerOverrides,
  };
  const settingsStore = {
    get: vi.fn(async () => stored ?? DEFAULT_AUDIOBOOK_SETTINGS),
  };
  const app = express();
  app.use(audiobookMetadataRoutes({ provider, settings: settingsStore }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server!.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string) => {
    const response = await fetch(url + path);
    return { status: response.status, body: (await response.json()) as unknown };
  };
  return { call, provider, settingsStore };
}

describe('audiobook metadata routes (#407)', () => {
  it('searches the catalog with the settings region', async () => {
    const hits = [{ asin: BOOK_ASIN, title: 'Project Hail Mary', authorNames: ['Andy Weir'], coverImageUrl: null, runtimeMinutes: 970, releaseDate: null }];
    const { call, provider } = await mount({
      searchBooks: vi.fn(async () => hits),
    });
    expect(await call('/search?q=project+hail+mary')).toEqual({ status: 200, body: hits });
    expect(provider.searchBooks).toHaveBeenCalledWith('project hail mary', 'us');
  });

  it('looks the region up per request, so a changed setting needs no restart', async () => {
    const { call, provider } = await mount(
      {},
      { ...DEFAULT_AUDIOBOOK_SETTINGS, metadataRegion: 'uk' },
    );
    expect((await call(`/book/${BOOK_ASIN}`)).status).toBe(200);
    expect(provider.getBook).toHaveBeenCalledWith(BOOK_ASIN, 'uk');
  });

  it('refuses a missing, blank or over-long query and asks nothing', async () => {
    const { call, provider } = await mount();
    for (const path of ['/search', '/search?q=', `/search?q=${'x'.repeat(101)}`]) {
      expect(await call(path)).toEqual({ status: 400, body: { error: 'invalid_query' } });
    }
    expect(provider.searchBooks).not.toHaveBeenCalled();
  });

  it('answers one book by its ASIN', async () => {
    const { call, provider } = await mount({
      getBook: vi.fn(async () => bookMetadata({ asin: BOOK_ASIN })),
    });
    expect(await call(`/book/${BOOK_ASIN}`)).toEqual({
      status: 200,
      body: bookMetadata({ asin: BOOK_ASIN }),
    });
    expect(provider.getBook).toHaveBeenCalledWith(BOOK_ASIN, 'us');
  });

  it('refuses a malformed ASIN and asks nothing', async () => {
    const { call, provider } = await mount();
    for (const asin of ['short', 'B08G9PRS1KX', 'B08G9PRS1-']) {
      expect(await call(`/book/${asin}`)).toEqual({ status: 400, body: { error: 'invalid_asin' } });
      expect(await call(`/book/${asin}/chapters`)).toEqual({
        status: 400,
        body: { error: 'invalid_asin' },
      });
      expect(await call(`/authors/${asin}`)).toEqual({
        status: 400,
        body: { error: 'invalid_asin' },
      });
    }
    expect(provider.getBook).not.toHaveBeenCalled();
    expect(provider.getChapters).not.toHaveBeenCalled();
    expect(provider.getAuthor).not.toHaveBeenCalled();
  });

  it('answers the chapters of a book', async () => {
    const chapters = [{ startMs: 0, endMs: 11264, title: 'Opening Credits' }];
    const { call, provider } = await mount({
      getChapters: vi.fn(async () => chapters),
    });
    expect(await call(`/book/${BOOK_ASIN}/chapters`)).toEqual({ status: 200, body: chapters });
    expect(provider.getChapters).toHaveBeenCalledWith(BOOK_ASIN, 'us');
  });

  it('searches authors by name and answers one by its ASIN', async () => {
    const hits = [{ asin: AUTHOR_ASIN, name: 'Andy Weir' }];
    const { call, provider } = await mount({
      searchAuthors: vi.fn(async () => hits),
      getAuthor: vi.fn(async () => authorMetadata()),
    });
    expect(await call('/authors?q=andy+weir')).toEqual({ status: 200, body: hits });
    expect(provider.searchAuthors).toHaveBeenCalledWith('andy weir');
    expect(await call(`/authors/${AUTHOR_ASIN}`)).toEqual({
      status: 200,
      body: authorMetadata(),
    });
    expect(provider.getAuthor).toHaveBeenCalledWith(AUTHOR_ASIN, 'us');
  });

  it('refuses a too-short author search', async () => {
    const { call, provider } = await mount();
    for (const path of ['/authors', '/authors?q=a']) {
      expect(await call(path)).toEqual({ status: 400, body: { error: 'invalid_query' } });
    }
    expect(provider.searchAuthors).not.toHaveBeenCalled();
  });

  it('maps provider failures to their static codes', async () => {
    const failing = (reason: 'not_found' | 'rate_limited' | 'upstream') =>
      vi.fn(async () => {
        throw new AudiobookMetadataError(reason);
      });
    const { call } = await mount({
      getBook: failing('not_found'),
      getChapters: failing('rate_limited'),
      searchAuthors: failing('upstream'),
    });
    expect(await call(`/book/${BOOK_ASIN}`)).toEqual({
      status: 404,
      body: { error: 'not_found' },
    });
    expect(await call(`/book/${BOOK_ASIN}/chapters`)).toEqual({
      status: 429,
      body: { error: 'rate_limited' },
    });
    expect(await call('/authors?q=andy+weir')).toEqual({
      status: 502,
      body: { error: 'upstream' },
    });
  });
});