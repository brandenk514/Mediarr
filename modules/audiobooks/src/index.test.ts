import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '@mediarr/module-api';
import type {
  AudiobookAuthorDto,
  AudiobookChapterDto,
  AudiobookDetailDto,
  AudiobookDto,
  AudiobookFileDto,
  AudiobookListBookDto,
  AudiobookNarratorDto,
  AudiobookSeriesCreditDto,
  AudiobookSeriesDto,
} from '@mediarr/shared';
import type { AudiobookLibraryStore } from './library/store.js';
import { createAudiobooksModule } from './index.js';

// The read routes don't touch the module context beyond the store seam; a
// stub satisfies the MediarrModule contract for mounting (same posture as
// the books module's test).
const stubCtx = {
  db: undefined as never,
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  enqueueJob: async () => '',
} as ModuleContext;

// Library-row ids for the route tests — uuid-shaped because the routes
// validate the path params before the store sees them.
const BOOK_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const AUTHOR_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const NARRATOR_ID = 'c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f';
const SERIES_ID = 'd4e5f6a7-b8c9-4d0e-9f1a-2b3c4d5e6f70';

function bookDto(overrides: Partial<AudiobookDto> = {}): AudiobookDto {
  return {
    id: BOOK_ID,
    title: 'The Hobbit',
    subtitle: null,
    description: null,
    publisher: 'Mariner Books',
    publishDate: '1937-01-01',
    publishPrecision: 'year',
    language: 'en',
    asin: null,
    isbn: null,
    explicit: false,
    abridged: false,
    genres: ['Fantasy'],
    tags: ['classic'],
    durationMs: null,
    path: '/data/media/audiobooks/J.R.R. Tolkien/The Hobbit',
    monitored: true,
    missingSince: null,
    lockedFields: [],
    createdAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

/**
 * A book as a list carries it (#411 review): no folder path — the
 * acceptance point keeps paths out of every list answer — and the credits
 * the tiles read.
 */
function bookListDto(overrides: Partial<AudiobookListBookDto> = {}): AudiobookListBookDto {
  // The detail's book minus its folder path: the lists answer no path at
  // all, not a null in one (#411 review).
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the destructuring drops the path the list leaves out
  const { path: _path, ...book } = bookDto();
  return { ...book, authors: [], series: [], coverUrl: null, ...overrides };
}

/** A series a book belongs to, with the sequence it holds (#411 review). */
function seriesCreditDto(
  overrides: Partial<AudiobookSeriesCreditDto> = {},
): AudiobookSeriesCreditDto {
  return { id: SERIES_ID, name: 'Middle-earth', sequence: '2', ...overrides };
}

function authorDto(overrides: Partial<AudiobookAuthorDto> = {}): AudiobookAuthorDto {
  return {
    id: AUTHOR_ID,
    name: 'J.R.R. Tolkien',
    sortName: 'Tolkien, J.R.R.',
    createdAt: '2026-12-15T00:00:00.000Z',
    coverUrl: null,
    ...overrides,
  };
}

function narratorDto(overrides: Partial<AudiobookNarratorDto> = {}): AudiobookNarratorDto {
  return {
    id: NARRATOR_ID,
    name: 'Andy Serkis',
    sortName: 'Serkis, Andy',
    createdAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

function seriesDto(overrides: Partial<AudiobookSeriesDto> = {}): AudiobookSeriesDto {
  return {
    id: SERIES_ID,
    name: 'Middle-earth',
    sortName: null,
    createdAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

function fileDto(overrides: Partial<AudiobookFileDto> = {}): AudiobookFileDto {
  return {
    id: 'file-1',
    bookId: BOOK_ID,
    libraryFileId: 'lf-1',
    role: 'audio',
    discNumber: 1,
    trackNumber: 1,
    playOrder: 1,
    ...overrides,
  };
}

function chapterDto(overrides: Partial<AudiobookChapterDto> = {}): AudiobookChapterDto {
  return {
    id: 'chapter-1',
    bookId: BOOK_ID,
    order: 1,
    startMs: 0,
    endMs: 60_000,
    title: 'A Long-expected Party',
    source: 'embedded',
    ...overrides,
  };
}

/**
 * Library-store fake for the read routes (#411) — the books module's fake
 * posture: tests feed the rows they need or the null/empty answers, and the
 * routes' validation is what the tests assert on.
 */
function fakeLibraryStore(overrides: Partial<AudiobookLibraryStore> = {}): AudiobookLibraryStore {
  return {
    getBooks: vi.fn(async () => []),
    getBookCount: vi.fn(async () => 0),
    getBook: vi.fn(async () => null),
    getAuthors: vi.fn(async () => []),
    getAuthorCount: vi.fn(async () => 0),
    getAuthorWithBooks: vi.fn(async () => null),
    getNarrators: vi.fn(async () => []),
    getNarratorCount: vi.fn(async () => 0),
    getNarratorWithBooks: vi.fn(async () => null),
    getSeries: vi.fn(async () => []),
    getSeriesCount: vi.fn(async () => 0),
    getSeriesWithBooks: vi.fn(async () => null),
    getFilterValues: vi.fn(async () => ({
      genres: [],
      tags: [],
      languages: [],
      publishers: [],
      decades: [],
    })),
    getRecentlyAdded: vi.fn(async () => ({ books: [], total: 0 })),
    ...overrides,
  };
}

const servers: Server[] = [];

async function mount(router: Router): Promise<string> {
  const app = express();
  // The server mounts the module router as-is (under /api/v1/modules/
  // audiobooks), so the routes keep their own paths here too.
  app.use(router);
  // Mirrors apps/server/src/app.ts: unhandled errors become a static 500.
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

afterAll(async () => {
  await Promise.all(
    servers.map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
});

describe('audiobooks module wiring', () => {
  it('exposes the audiobooks descriptor', () => {
    const mod = createAudiobooksModule();
    expect(mod.descriptor.id).toBe('audiobooks');
    expect(mod.descriptor.name).toBe('Audiobooks');
  });
});

describe('GET /books (issue #411)', () => {
  it('answers with the book list and its total — no folder path, with the credits (#411 review)', async () => {
    const store = fakeLibraryStore({ getBooks: vi.fn(async () => [bookListDto()]) });
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/books`);
    expect(res.status).toBe(200);
    const answer = (await res.json()) as { books: AudiobookListBookDto[]; total: number };
    expect(answer).toEqual({ books: [bookListDto()], total: 1 });
    // The acceptance point: a list answer carries no folder path at all.
    expect(answer.books[0]).not.toHaveProperty('path');
    // No page requested: the rows are every answer, so no count query.
    expect(store.getBookCount).not.toHaveBeenCalled();
  });

  it('asks the store for the count when a page is requested', async () => {
    const store = fakeLibraryStore({
      getBooks: vi.fn(async () => [bookListDto()]),
      getBookCount: vi.fn(async () => 7),
    });
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/books?limit=2&offset=4`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ books: [bookListDto()], total: 7 });
    expect(store.getBookCount).toHaveBeenCalled();
  });

  it('passes the validated query — filters and booleans — to the store', async () => {
    const store = fakeLibraryStore();
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(
      `${url}/books?q=hobbit&sort=title.desc&abridged=true&explicit=false&missingFiles=false&missingMetadata=false&decade=1990`,
    );
    expect(res.status).toBe(200);
    expect(store.getBooks).toHaveBeenCalledWith(
      expect.objectContaining({
        q: 'hobbit',
        sort: 'title.desc',
        abridged: true,
        explicit: false,
        missingFiles: false,
        missingMetadata: false,
        decade: 1990,
      }),
      undefined,
    );
  });

  it('asks who is listening only for lists by progress (#417)', async () => {
    const store = fakeLibraryStore();
    const someone = { userId: 'anna' };
    const listener = vi.fn(() => someone);
    const url = await mount(
      createAudiobooksModule({ libraryStore: store, listener }).createRouter(stubCtx),
    );
    await fetch(`${url}/books?sort=title.asc`);
    expect(listener).not.toHaveBeenCalled();
    for (const query of ['progress=played', 'sort=progress.asc', 'sort=listened.desc']) {
      expect((await fetch(`${url}/books?${query}&limit=5&offset=5`)).status).toBe(200);
      expect(store.getBooks).toHaveBeenLastCalledWith(expect.anything(), someone);
      expect(store.getBookCount).toHaveBeenLastCalledWith(expect.anything(), someone);
    }
    const nobody = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );
    expect((await fetch(`${nobody}/books?progress=played`)).status).toBe(401);
  });

  it('answers the decades /filters can return and the edit bounds the filters carry (#411 review)', async () => {
    const store = fakeLibraryStore();
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    // A book from 1899 answers decade 1890 in /filters, and it must be
    // askable — as must decade 0, the decade of a year-0001 book, which
    // make_date refuses to build.
    for (const [query, decade] of [
      ['decade=1890', 1890],
      ['decade=0', 0],
      ['decade=9990', 9990],
    ] as const) {
      const res = await fetch(`${url}/books?${query}`);
      expect(res.status, query).toBe(200);
      expect(store.getBooks).toHaveBeenCalledWith(expect.objectContaining({ decade }), undefined);
    }
    // The edit's bounds (#408): a publisher of 500 and a language of 100
    // characters are what the library can hold, so /books must take them.
    const res = await fetch(
      `${url}/books?publisher=${'p'.repeat(500)}&language=${'e'.repeat(100)}`,
    );
    expect(res.status).toBe(200);
  });

  it('rejects an unknown sort, a bad boolean, a bad decade and a bad id with 400 invalid_query', async () => {
    const store = fakeLibraryStore();
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    for (const query of [
      'sort=bogus',
      'sort=title.ascending',
      'missingFiles=yes',
      'abridged=1',
      'decade=9991',
      'decade=10000',
      'decade=abc',
      `authorId=${'not-a-uuid'}`,
      'limit=0',
      'limit=201',
      'offset=-1',
      // The NUL the Postgres text type rejects fails the query rather than
      // matching nothing — a 400 at the gate, the way `q` refuses it (#411
      // review; /books?genre=%00 answered 500).
      'genre=a%00b',
      'tag=a%00b',
      'language=a%00b',
      'publisher=a%00b',
      // Past the edit's bounds (#408): longer than the library can hold.
      `publisher=${'p'.repeat(501)}`,
      `language=${'e'.repeat(101)}`,
    ]) {
      const res = await fetch(`${url}/books?${query}`);
      expect(res.status, query).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_query' });
    }
    expect(store.getBooks).not.toHaveBeenCalled();
  });
});

describe('GET /books/:bookId (issue #411)', () => {
  it('answers with the book and everything its detail shows — the path kept, the series with their sequences (#411 review)', async () => {
    const detail: AudiobookDetailDto = {
      book: bookDto(),
      authors: [authorDto()],
      narrators: [narratorDto()],
      series: [seriesCreditDto()],
      files: [fileDto()],
      chapters: [chapterDto()],
      coverUrl: null,
      coverSource: null,
    };
    const store = fakeLibraryStore({ getBook: vi.fn(async () => detail) });
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/books/${BOOK_ID}`);
    expect(res.status).toBe(200);
    const answer = (await res.json()) as AudiobookDetailDto;
    expect(answer).toEqual(detail);
    // The detail keeps the folder path — only the lists leave it out
    // (#411 review), and the series answer their sequences.
    expect(answer.book).toHaveProperty('path');
    expect(answer.series[0]).toEqual({
      id: SERIES_ID,
      name: 'Middle-earth',
      sequence: '2',
    });
    expect(store.getBook).toHaveBeenCalledWith(BOOK_ID);
  });

  it('maps an absent book to 404 not_found', async () => {
    const url = await mount(
      createAudiobooksModule({ libraryStore: fakeLibraryStore() }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/books/${BOOK_ID}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects a non-uuid book id with 400 invalid_book_id', async () => {
    const store = fakeLibraryStore();
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/books/not-a-uuid`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_book_id' });
    expect(store.getBook).not.toHaveBeenCalled();
  });
});

describe('GET /authors (issue #411)', () => {
  it('answers with the author list and its total', async () => {
    const store = fakeLibraryStore({ getAuthors: vi.fn(async () => [authorDto()]) });
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/authors`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ authors: [authorDto()], total: 1 });
  });

  it('passes the search text to the store', async () => {
    const store = fakeLibraryStore();
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/authors?q=tolkien`);
    expect(res.status).toBe(200);
    expect(store.getAuthors).toHaveBeenCalledWith(expect.objectContaining({ q: 'tolkien' }));
  });
});

describe('GET /authors/:authorId (issue #411)', () => {
  it('answers with the author and their books', async () => {
    const store = fakeLibraryStore({
      getAuthorWithBooks: vi.fn(async () => ({
        author: authorDto(),
        books: [bookListDto()],
        total: 1,
        coverSource: null,
      })),
    });
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/authors/${AUTHOR_ID}`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      author: authorDto(),
      books: [bookListDto()],
      total: 1,
      coverSource: null,
    });
    expect(store.getAuthorWithBooks).toHaveBeenCalledWith(AUTHOR_ID, expect.anything());
  });

  it('maps an absent author to 404 not_found', async () => {
    const url = await mount(
      createAudiobooksModule({ libraryStore: fakeLibraryStore() }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/authors/${AUTHOR_ID}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects a non-uuid author id with 400 invalid_author_id', async () => {
    const store = fakeLibraryStore();
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/authors/not-a-uuid`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_author_id' });
    expect(store.getAuthorWithBooks).not.toHaveBeenCalled();
  });
});

describe('GET /narrators and /series (issue #411)', () => {
  it('answers the narrator list', async () => {
    const store = fakeLibraryStore({ getNarrators: vi.fn(async () => [narratorDto()]) });
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/narrators`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ narrators: [narratorDto()], total: 1 });
  });

  it('answers the series list', async () => {
    const store = fakeLibraryStore({ getSeries: vi.fn(async () => [seriesDto()]) });
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/series`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ series: [seriesDto()], total: 1 });
  });

  it('answers a narrator detail, a series detail, and their 400s and 404s', async () => {
    const store = fakeLibraryStore({
      getNarratorWithBooks: vi.fn(async () => ({
        narrator: narratorDto(),
        books: [bookListDto()],
        total: 1,
      })),
      getSeriesWithBooks: vi.fn(async () => ({
        series: seriesDto(),
        books: [bookListDto()],
        total: 1,
      })),
    });
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const narratorRes = await fetch(`${url}/narrators/${NARRATOR_ID}`);
    expect(narratorRes.status).toBe(200);
    await expect(narratorRes.json()).resolves.toEqual({
      narrator: narratorDto(),
      books: [bookListDto()],
      total: 1,
    });

    const seriesRes = await fetch(`${url}/series/${SERIES_ID}`);
    expect(seriesRes.status).toBe(200);
    await expect(seriesRes.json()).resolves.toEqual({
      series: seriesDto(),
      books: [bookListDto()],
      total: 1,
    });

    for (const [path, error] of [
      [`/narrators/not-a-uuid`, 'invalid_narrator_id'],
      [`/series/not-a-uuid`, 'invalid_series_id'],
    ] as const) {
      const res = await fetch(`${url}${path}`);
      expect(res.status, path).toBe(400);
      await expect(res.json()).resolves.toEqual({ error });
    }

    const absentStore = fakeLibraryStore();
    const absentUrl = await mount(
      createAudiobooksModule({ libraryStore: absentStore }).createRouter(stubCtx),
    );
    for (const path of [`/narrators/${NARRATOR_ID}`, `/series/${SERIES_ID}`]) {
      const res = await fetch(`${absentUrl}${path}`);
      expect(res.status, path).toBe(404);
      await expect(res.json()).resolves.toEqual({ error: 'not_found' });
    }
    expect(absentStore.getNarratorWithBooks).toHaveBeenCalledWith(NARRATOR_ID, expect.anything());
    expect(absentStore.getSeriesWithBooks).toHaveBeenCalledWith(SERIES_ID, expect.anything());
  });
});

describe('GET /filters and /recently-added (issue #411)', () => {
  it('answers the filter values the library holds', async () => {
    const store = fakeLibraryStore({
      getFilterValues: vi.fn(async () => ({
        genres: ['Fantasy'],
        tags: ['classic'],
        languages: ['en'],
        publishers: ['Mariner Books'],
        decades: [1930],
      })),
    });
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/filters`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      genres: ['Fantasy'],
      tags: ['classic'],
      languages: ['en'],
      publishers: ['Mariner Books'],
      decades: [1930],
    });
  });

  it('answers the recently-added books and their total', async () => {
    const store = fakeLibraryStore({
      getRecentlyAdded: vi.fn(async () => ({ books: [bookListDto()], total: 3 })),
    });
    const url = await mount(
      createAudiobooksModule({ libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/recently-added?limit=3`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ books: [bookListDto()], total: 3 });
  });
});