import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudiobookMetadataError } from '@mediarr/module-audiobooks';
import { DEFAULT_AUDIOBOOK_SETTINGS, artworkUrl } from '@mediarr/shared';
import { requireAdmin } from '../auth/middleware.js';
import type { SessionData } from '../auth/sessions.js';
import type { ArtworkCache } from '../artwork/cache.js';
import { fromPictureFile, versionOf, type Pictures } from '../artwork/pictures.js';
import { CoverUrlError, fetchCoverUrl } from './url.js';
import { audiobookCoverRoutes, type AudiobookCoverRouteDeps } from './routes.js';
import type { AudiobookCoverStore } from './store.js';

/**
 * The audiobook cover routes (M24, issue #410): the hand on a book's cover
 * and an author's image. The address fetch (#410's own file) and ffmpeg's
 * picture drawing are mocked here — url.test.ts and the artwork tests cover
 * what they do.
 */

vi.mock('./url.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./url.js')>()),
  fetchCoverUrl: vi.fn(),
}));
vi.mock('../artwork/pictures.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../artwork/pictures.js')>()),
  fromPictureFile: vi.fn(),
}));

const AT = new Date('2026-12-31T10:00:00Z');
const BOOK = '11111111-1111-4111-8111-111111111111';
const AUTHOR = '55555555-5555-4555-8555-555555555555';
const ASIN = 'B08G9PH11Z';
const COVER_URL = 'https://m.media-amazon.com/images/I/81Nzlrfud+L.jpg';
const AUTHOR_URL = 'https://images-na.ssl-images-amazon.com/images/S/amzn-author-media-prod/x.jpg';
const PICTURES: Pictures = new Map([[600, Buffer.from('a-drawn-jpeg')]]);
const VERSION = versionOf(PICTURES);

const fetched = vi.mocked(fetchCoverUrl);
const drawn = vi.mocked(fromPictureFile);

let server: Server | undefined;
afterEach(() => {
  server?.close();
  vi.restoreAllMocks();
});

/** The cover store behind the routes, with any method a test replaces. */
function fakeStore(over: Partial<AudiobookCoverStore> = {}): AudiobookCoverStore {
  return {
    book: vi.fn(async () => ({ asin: ASIN }) as never),
    author: vi.fn(async () => ({ id: AUTHOR }) as never),
    saveCover: vi.fn(async () => {}),
    removeCover: vi.fn(async () => {}),
    ...over,
  };
}

/**
 * Mounts the cover routes behind the real admin gate and the real 1 MB JSON
 * limit the app gives every route (#410's upload rides past it), with the
 * store, the cache, the provider and the settings mocked behind them.
 */
async function mount(
  role: 'admin' | 'user' = 'admin',
  overrides: Partial<AudiobookCoverRouteDeps> = {},
) {
  const store = fakeStore();
  const cache: Pick<ArtworkCache, 'write' | 'asFile' | 'remove'> = {
    write: vi.fn(async () => {}),
    // The picture drawing is mocked; the file the bytes ride as is unused.
    asFile: vi.fn(async (_bytes, task) => task({} as never)),
    remove: vi.fn(async () => {}),
  };
  const provider: AudiobookCoverRouteDeps['provider'] = {
    getBook: vi.fn(async () => ({ coverImageUrl: COVER_URL }) as never),
    getAuthor: vi.fn(async () => ({ imageUrl: AUTHOR_URL }) as never),
  };
  const settings: AudiobookCoverRouteDeps['settings'] = {
    get: vi.fn(async () => DEFAULT_AUDIOBOOK_SETTINGS),
  };
  const startArtwork = vi.fn(async () => {});
  fetched.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]));
  drawn.mockReset().mockResolvedValue(PICTURES);

  const deps: AudiobookCoverRouteDeps = {
    store,
    cache,
    provider,
    settings,
    startArtwork,
    now: () => AT,
    ...overrides,
  };

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use((req: Request, _res: Response, next: NextFunction) => {
    req.session = {
      userId: 'u1',
      username: 'tester',
      role,
      epoch: '0',
      createdAt: AT.toISOString(),
    } satisfies SessionData;
    next();
  });
  app.use(requireAdmin);
  // Mounted under the path setupAudiobooks gives it (#408's lesson, pinned
  // by the combined-mount test below).
  app.use('/audiobooks', audiobookCoverRoutes(deps));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    expect(error.message).toBeTruthy();
    res.status(500).json({ error: 'internal_error' });
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server!.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, init?: RequestInit) => {
    const response = await fetch(url + path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...init,
    });
    return {
      status: response.status,
      body: response.status === 204 ? null : ((await response.json()) as Record<string, unknown>),
    };
  };
  return { store: deps.store, cache: deps.cache, provider: deps.provider, startArtwork: deps.startArtwork, call };
}

/** Every cover route, for the gate tests below. */
const ROUTES: ReadonlyArray<[string, string]> = [
  ['PUT', `/audiobooks/covers/${BOOK}`],
  ['PUT', `/audiobooks/covers/${BOOK}/url`],
  ['POST', `/audiobooks/covers/${BOOK}/upload`],
  ['DELETE', `/audiobooks/covers/${BOOK}`],
  ['PUT', `/audiobooks/authors/${AUTHOR}/cover`],
  ['POST', `/audiobooks/authors/${AUTHOR}/cover/upload`],
  ['DELETE', `/audiobooks/authors/${AUTHOR}/cover`],
];

describe('the audiobook cover routes (#410)', () => {
  it('picks a cover from the provider, and stores it as a hand-set one', async () => {
    const { store, cache, provider, call } = await mount();
    const { status, body } = await call('PUT', `/audiobooks/covers/${BOOK}`, { body: '{}' });
    expect(status).toBe(200);
    expect(body).toEqual({
      source: 'manual',
      version: VERSION,
      url: artworkUrl('audiobook', BOOK, 'cover', VERSION),
    });
    // The book's own ASIN, asked in the setting's region (#407).
    expect(provider.getBook).toHaveBeenCalledWith(ASIN, 'us');
    expect(fetched).toHaveBeenCalledWith(COVER_URL);
    expect(cache.write).toHaveBeenCalledWith(
      { kind: 'audiobook', titleId: BOOK, type: 'cover', version: VERSION },
      PICTURES,
    );
    expect(store.saveCover).toHaveBeenCalledWith('audiobook', BOOK, {
      source: 'manual',
      sourceKey: 'provider',
      version: VERSION,
      providerKey: JSON.stringify({ from: 'audnexus', asin: ASIN }),
      providerCheckedAt: AT,
      checkedAt: AT,
    });
  });

  it('takes the ASIN and the region the body names', async () => {
    const { store, provider, call } = await mount();
    const { status } = await call('PUT', `/audiobooks/covers/${BOOK}`, {
      body: JSON.stringify({ asin: 'B0ABCDE123', region: 'uk' }),
    });
    expect(status).toBe(200);
    expect(provider.getBook).toHaveBeenCalledWith('B0ABCDE123', 'uk');
    expect(store.saveCover).toHaveBeenCalledWith(
      'audiobook',
      BOOK,
      expect.objectContaining({
        providerKey: JSON.stringify({ from: 'audnexus', asin: 'B0ABCDE123' }),
      }),
    );
  });

  it('answers 400 for an id or an ASIN that is not one', async () => {
    const { store, call } = await mount();
    expect((await call('PUT', '/audiobooks/covers/not-a-uuid')).status).toBe(400);
    expect(
      (await call('PUT', `/audiobooks/covers/${BOOK}`, { body: JSON.stringify({ asin: 'short' }) }))
        .status,
    ).toBe(400);
    expect(store.book).not.toHaveBeenCalled();
  });

  it('answers 409 when the book carries no ASIN to ask for', async () => {
    const { call } = await mount('admin', {
      store: fakeStore({ book: vi.fn(async () => ({ asin: null }) as never) }),
    });
    const { status, body } = await call('PUT', `/audiobooks/covers/${BOOK}`, { body: '{}' });
    expect(status).toBe(409);
    expect(body).toEqual({ error: 'no_asin' });
  });

  it('answers 404 for a book that is not there', async () => {
    const { call } = await mount('admin', {
      store: fakeStore({ book: vi.fn(async () => null) }),
    });
    const { status, body } = await call('PUT', `/audiobooks/covers/${BOOK}`, { body: '{}' });
    expect(status).toBe(404);
    expect(body).toEqual({ error: 'book_not_found' });
  });

  it('answers 404 when the provider has no cover of the book', async () => {
    const { call, store } = await mount('admin', {
      provider: { getBook: vi.fn(async () => ({ coverImageUrl: null }) as never), getAuthor: vi.fn() },
    });
    const { status, body } = await call('PUT', `/audiobooks/covers/${BOOK}`, { body: '{}' });
    expect(status).toBe(404);
    expect(body).toEqual({ error: 'no_cover' });
    expect(fetched).not.toHaveBeenCalled();
    expect(store.saveCover).not.toHaveBeenCalled();
  });

  it('answers the provider\'s failures the way #407\'s routes answer them', async () => {
    for (const [reason, status] of [
      ['not_found', 404],
      ['rate_limited', 429],
      ['upstream', 502],
      ['invalid_response', 502],
    ] as const) {
      const { call } = await mount('admin', {
        provider: {
          getBook: vi.fn(async () => {
            throw new AudiobookMetadataError(reason);
          }),
          getAuthor: vi.fn(),
        },
      });
      const answer = await call('PUT', `/audiobooks/covers/${BOOK}`, { body: '{}' });
      expect(answer.status).toBe(status);
      expect(answer.body).toEqual({ error: reason });
      server?.close();
    }
  });

  it('answers a cover address\'s failures with static codes, never the address', async () => {
    for (const [reason, status, code] of [
      ['blocked', 400, 'url_blocked'],
      ['too_large', 413, 'image_too_large'],
      ['timeout', 502, 'timeout'],
      ['unreachable', 502, 'unreachable'],
      ['bad_answer', 502, 'bad_answer'],
      ['too_many_redirects', 502, 'too_many_redirects'],
    ] as const) {
      const { call, store } = await mount();
      fetched.mockRejectedValue(new CoverUrlError(reason));
      const answer = await call('PUT', `/audiobooks/covers/${BOOK}/url`, {
        body: JSON.stringify({ url: 'https://example.com/c.jpg' }),
      });
      expect(answer.status).toBe(status);
      expect(answer.body).toEqual({ error: code });
      expect(store.saveCover).not.toHaveBeenCalled();
      server?.close();
    }
  });

  it('answers 415 for an upload that is not a picture, whatever it is named', async () => {
    const { call, store } = await mount();
    drawn.mockResolvedValue(null);
    const { status, body } = await call('POST', `/audiobooks/covers/${BOOK}/upload`, {
      headers: { 'content-type': 'image/jpeg' },
      body: Buffer.from('<svg onload=alert(1)>'),
    });
    expect(status).toBe(415);
    expect(body).toEqual({ error: 'not_an_image' });
    expect(store.saveCover).not.toHaveBeenCalled();
  });

  it('takes an upload past the JSON limit, and checks it by content', async () => {
    const { store, call } = await mount();
    // 1.5 MB: past the global express.json limit the app gives every route.
    const { status, body } = await call('POST', `/audiobooks/covers/${BOOK}/upload`, {
      headers: { 'content-type': 'image/jpeg' },
      body: Buffer.alloc(1024 * 1024 + 512 * 1024, 7),
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({ source: 'manual' });
    expect(store.saveCover).toHaveBeenCalledWith(
      'audiobook',
      BOOK,
      expect.objectContaining({ sourceKey: 'upload', providerKey: null }),
    );
  });

  it('answers 400 to an empty upload and to a JSON body on the upload route', async () => {
    const { call } = await mount();
    expect(
      (
        await call('POST', `/audiobooks/covers/${BOOK}/upload`, {
          headers: { 'content-type': 'image/jpeg' },
          body: Buffer.alloc(0),
        })
      ).status,
    ).toBe(400);
    // The global JSON parser takes it before the route's raw parser does,
    // and an object is not a picture.
    expect(
      (await call('POST', `/audiobooks/covers/${BOOK}/upload`, { body: '{"a":1}' })).status,
    ).toBe(400);
  });

  it('sets a cover by an address on the open web', async () => {
    const { store, call } = await mount();
    const { status, body } = await call('PUT', `/audiobooks/covers/${BOOK}/url`, {
      body: JSON.stringify({ url: 'https://example.com/c.jpg' }),
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({ source: 'manual', version: VERSION });
    expect(fetched).toHaveBeenCalledWith('https://example.com/c.jpg');
    expect(store.saveCover).toHaveBeenCalledWith(
      'audiobook',
      BOOK,
      expect.objectContaining({
        sourceKey: 'https://example.com/c.jpg',
        providerKey: null,
        providerCheckedAt: null,
      }),
    );
  });

  it('answers 400 for a URL request without an address', async () => {
    const { call } = await mount();
    expect((await call('PUT', `/audiobooks/covers/${BOOK}/url`, { body: '{}' })).status).toBe(400);
    expect(
      (
        await call('PUT', `/audiobooks/covers/${BOOK}/url`, {
          body: JSON.stringify({ url: '   ' }),
        })
      ).status,
    ).toBe(400);
  });

  it('removes a book\'s cover, its row and its files at once', async () => {
    const { store, cache, startArtwork, call } = await mount();
    const { status } = await call('DELETE', `/audiobooks/covers/${BOOK}`);
    expect(status).toBe(204);
    expect(cache.remove).toHaveBeenCalledWith({
      kind: 'audiobook',
      titleId: BOOK,
      type: 'cover',
    });
    expect(store.removeCover).toHaveBeenCalledWith('audiobook', BOOK);
    // The removal starts the artwork job, so the automatic cover comes back
    // without waiting the job's six-hour schedule (#826 review).
    expect(startArtwork).toHaveBeenCalledOnce();
  });

  it('picks an author\'s image by the ASIN the result carries', async () => {
    const { store, cache, provider, call } = await mount();
    const { status, body } = await call('PUT', `/audiobooks/authors/${AUTHOR}/cover`, {
      body: JSON.stringify({ asin: ASIN }),
    });
    expect(status).toBe(200);
    expect(body).toEqual({
      source: 'manual',
      version: VERSION,
      url: artworkUrl('audiobookAuthor', AUTHOR, 'cover', VERSION),
    });
    expect(provider.getAuthor).toHaveBeenCalledWith(ASIN, 'us');
    expect(cache.write).toHaveBeenCalledWith(
      { kind: 'audiobookAuthor', titleId: AUTHOR, type: 'cover', version: VERSION },
      PICTURES,
    );
    expect(store.saveCover).toHaveBeenCalledWith(
      'audiobookAuthor',
      AUTHOR,
      expect.objectContaining({ sourceKey: 'provider' }),
    );
  });

  it('answers 400 for an author pick without an ASIN, and 404 for an author that is not there', async () => {
    const { provider, call } = await mount('admin', {
      store: fakeStore({ author: vi.fn(async () => null) }),
    });
    expect(
      (await call('PUT', `/audiobooks/authors/${AUTHOR}/cover`, { body: '{}' })).status,
    ).toBe(400);
    expect(provider.getAuthor).not.toHaveBeenCalled();
    const missing = await call('PUT', `/audiobooks/authors/${AUTHOR}/cover`, {
      body: JSON.stringify({ asin: ASIN }),
    });
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'author_not_found' });
  });

  it('uploads and removes an author\'s image', async () => {
    const { store, cache, startArtwork, call } = await mount();
    expect(
      (
        await call('POST', `/audiobooks/authors/${AUTHOR}/cover/upload`, {
          headers: { 'content-type': 'image/png' },
          body: Buffer.from('png-bytes'),
        })
      ).status,
    ).toBe(200);
    expect(store.saveCover).toHaveBeenCalledWith(
      'audiobookAuthor',
      AUTHOR,
      expect.objectContaining({ sourceKey: 'upload' }),
    );
    expect((await call('DELETE', `/audiobooks/authors/${AUTHOR}/cover`)).status).toBe(204);
    expect(cache.remove).toHaveBeenCalledWith({
      kind: 'audiobookAuthor',
      titleId: AUTHOR,
      type: 'cover',
    });
    expect(store.removeCover).toHaveBeenCalledWith('audiobookAuthor', AUTHOR);
    // The author's removal starts the job too (#826 review).
    expect(startArtwork).toHaveBeenCalledOnce();
  });

  // The signed-out side (401) is pinned for every route by app.access.test.ts.
  it.each(ROUTES)('turns %s away from signed-in non-admins', async (method, path) => {
    const { call } = await mount('user');
    expect((await call(method, path)).status).toBe(403);
  });

  it('answers beside the edit routes, not over them (#408\'s lesson)', async () => {
    fetched.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]));
    drawn.mockReset().mockResolvedValue(PICTURES);
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use((req: Request, _res: Response, next: NextFunction) => {
      req.session = {
        userId: 'u1',
        username: 'tester',
        role: 'admin',
        epoch: '0',
        createdAt: AT.toISOString(),
      } satisfies SessionData;
      next();
    });
    app.use(requireAdmin);
    // The edit router's shape, mounted first as setupAudiobooks mounts it.
    app.use(
      '/audiobooks',
      express.Router()
        .put('/:bookId', (_req, res) => void res.json({ from: 'edit' }))
        .put('/authors/:authorId', (_req, res) => void res.json({ from: 'edit' }))
        .delete('/authors/:authorId', (_req, res) => void res.json({ from: 'edit' })),
    );
    app.use(
      '/audiobooks',
      audiobookCoverRoutes({
        store: fakeStore(),
        cache: {
          write: vi.fn(async () => {}),
          asFile: vi.fn(async (_bytes, task) => task({} as never)),
          remove: vi.fn(async () => {}),
        },
        provider: {
          getBook: vi.fn(async () => ({ coverImageUrl: COVER_URL }) as never),
          getAuthor: vi.fn(async () => ({ imageUrl: AUTHOR_URL }) as never),
        },
        settings: { get: vi.fn(async () => DEFAULT_AUDIOBOOK_SETTINGS) },
        startArtwork: vi.fn(async () => {}),
        now: () => AT,
      }),
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server!.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await fetch(`${base}/audiobooks/covers/${BOOK}`, { method: 'PUT' })).status).toBe(200);
    const authorPick = await fetch(`${base}/audiobooks/authors/${AUTHOR}/cover`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ asin: ASIN }),
    });
    expect(authorPick.status).toBe(200);
    // The edit router's own routes are untouched by the mount beside them.
    expect(await (await fetch(`${base}/audiobooks/${BOOK}`, { method: 'PUT' })).json()).toEqual({
      from: 'edit',
    });
    expect(
      await (await fetch(`${base}/audiobooks/authors/${AUTHOR}`, { method: 'DELETE' })).json(),
    ).toEqual({ from: 'edit' });
  });
});