import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIOBOOK_BATCH_EDIT_LIMIT,
  DEFAULT_AUDIOBOOK_SETTINGS,
  type AudiobookDto,
  type AudiobookSettings,
} from '@mediarr/shared';
import { requireAdmin } from '../auth/middleware.js';
import type { SessionData } from '../auth/sessions.js';
import { ManagementError } from '../management/service.js';
import type { RootFolderRow } from '../root-folders/store.js';
import { audiobookScanRoutes } from '../audiobooks-scan/routes.js';
import type { AudiobookScanStore } from '../audiobooks-scan/store.js';
import { audiobookEditRoutes } from './routes.js';
import type { AudiobookEditStore, AudiobookEntityDto } from './store.js';

const AT = new Date('2026-12-31T10:00:00Z');
const BOOK = '11111111-1111-4111-8111-111111111111';
const BOOK_2 = '22222222-2222-4222-8222-222222222222';
const FILE = '33333333-3333-4333-8333-333333333333';
const FILE_2 = '44444444-4444-4444-8444-444444444444';
const AUTHOR = '55555555-5555-4555-8555-555555555555';
const NARRATOR = '66666666-6666-4666-8666-666666666666';
const SERIES = '77777777-7777-4777-8777-777777777777';

const BOOK_ROW: AudiobookDto = {
  id: BOOK,
  title: 'Good Omens',
  subtitle: null,
  description: 'A discworld novel.',
  publisher: null,
  publishDate: null,
  publishPrecision: null,
  language: null,
  asin: null,
  isbn: null,
  explicit: false,
  abridged: false,
  genres: [],
  tags: [],
  durationMs: null,
  path: '/media/audiobooks/Good Omens',
  monitored: true,
  missingSince: null,
  lockedFields: [],
  createdAt: AT.toISOString(),
};

const ENTITY: AudiobookEntityDto = {
  id: AUTHOR,
  name: 'Terry Pratchett',
  sortName: null,
  createdAt: AT.toISOString(),
};

let server: Server | undefined;
afterEach(() => {
  server?.close();
});

/**
 * Mounts the edit routes behind the real admin gate (#408: non-admins get
 * 403 on every route), with a session installed like requireAuth would and
 * a mocked store behind them.
 */
async function mount(role: 'admin' | 'user' | 'none' = 'admin') {
  const store: AudiobookEditStore = {
    editBook: vi.fn(async () => BOOK_ROW),
    setLocks: vi.fn(async () => BOOK_ROW),
    setPlayOrder: vi.fn(async () => BOOK_ROW),
    batchEdit: vi.fn(async () => ({ updated: 2 })),
    renameAuthor: vi.fn(async () => ENTITY),
    deleteAuthor: vi.fn(async () => {}),
    renameNarrator: vi.fn(async () => ENTITY),
    deleteNarrator: vi.fn(async () => {}),
    renameSeries: vi.fn(async () => ENTITY),
    deleteSeries: vi.fn(async () => {}),
    renameTags: vi.fn(async () => ({ updated: 1 })),
    removeTag: vi.fn(async () => ({ updated: 1 })),
    renameGenres: vi.fn(async () => ({ updated: 1 })),
    removeGenre: vi.fn(async () => ({ updated: 1 })),
  };
  // The play-order correction's rescan (#408 review): the mocks the
  // routes reach for, a null target by default so the trigger stays out.
  const rescan: Pick<AudiobookScanStore, 'rescanTarget'> = {
    rescanTarget: vi.fn(async () => null),
  };
  const libraryScanTrigger = {
    scan: vi.fn(async (_rootFolderId: string) => 'job-scan'),
    scanFolder: vi.fn(async (_rootFolderId: string, _folder: string) => 'job-folder'),
  };
  const app = express();
  app.use(express.json());
  if (role !== 'none') {
    app.use((req: Request, _res: Response, next: NextFunction) => {
      req.session = {
        userId: 'u1',
        username: 'tester',
        role,
        epoch: '0',
        createdAt: '2026-12-31T10:00:00.000Z',
      } satisfies SessionData;
      next();
    });
  }
  // The gate routes.admin applies at the mount (#408's acceptance), the
  // real middleware rather than a stand-in.
  app.use(requireAdmin);
  app.use(audiobookEditRoutes({ store, rescan, libraryScanTrigger }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    expect(error.message).toBeTruthy();
    res.status(500).json({ error: 'internal_error' });
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server!.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(url + path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      body: response.status === 204 ? null : ((await response.json()) as unknown),
    };
  };
  return { call, store, rescan, libraryScanTrigger };
}

/** Every route the module serves, with a body that passes its schema. */
const ROUTES: ReadonlyArray<readonly [string, string, unknown?]> = [
  ['PUT', `/${BOOK}`, { title: 'New Title' }],
  ['PUT', `/${BOOK}/locks`, { lockedFields: ['title'] }],
  ['PUT', `/${BOOK}/play-order`, { libraryFileIds: [FILE] }],
  ['POST', '/batch', { bookIds: [BOOK], set: { title: 'New Title' } }],
  ['PUT', `/authors/${AUTHOR}`, { name: 'New Name' }],
  ['DELETE', `/authors/${AUTHOR}`],
  ['PUT', `/narrators/${NARRATOR}`, { name: 'New Name' }],
  ['DELETE', `/narrators/${NARRATOR}`],
  ['PUT', `/series/${SERIES}`, { name: 'New Name' }],
  ['DELETE', `/series/${SERIES}`],
  ['POST', '/tags/rename', { from: 'old', to: 'new' }],
  ['POST', '/tags/remove', { value: 'old' }],
  ['POST', '/genres/rename', { from: 'old', to: 'new' }],
  ['POST', '/genres/remove', { value: 'old' }],
];

describe('audiobook edit routes (#408)', () => {
  it('answers 403 to a non-admin and to no session, on every route', async () => {
    for (const role of ['user', 'none'] as const) {
      const { call, store } = await mount(role);
      for (const [method, path, body] of ROUTES) {
        expect(await call(method, path, body)).toEqual({ status: 403, body: { error: 'forbidden' } });
      }
      for (const fn of Object.values(store)) {
        expect(fn).not.toHaveBeenCalled();
      }
      server?.close();
    }
  });

  it('edits one book through the store and answers the row', async () => {
    const { call, store } = await mount();
    expect(await call('PUT', `/${BOOK}`, { title: 'New Title', tags: ['a'] })).toEqual({
      status: 200,
      body: BOOK_ROW,
    });
    expect(store.editBook).toHaveBeenCalledWith(BOOK, { title: 'New Title', tags: ['a'] });
  });

  it('refuses an edit that names no field, splits the date pair, or carries extras', async () => {
    const { call, store } = await mount();
    for (const body of [
      {},
      { publishDate: '2020-01-01' },
      { publishPrecision: 'day' },
      { title: 'x', extra: 1 },
      { title: '' },
      { title: 42 },
    ]) {
      expect(await call('PUT', `/${BOOK}`, body)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    expect(await call('PUT', '/not-a-uuid', { title: 'x' })).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect(store.editBook).not.toHaveBeenCalled();
  });

  it('replaces the lock list, the empty list included', async () => {
    const { call, store } = await mount();
    expect((await call('PUT', `/${BOOK}/locks`, { lockedFields: ['title', 'description'] })).status).toBe(200);
    expect(store.setLocks).toHaveBeenLastCalledWith(BOOK, ['title', 'description']);
    expect((await call('PUT', `/${BOOK}/locks`, { lockedFields: [] })).status).toBe(200);
    expect(store.setLocks).toHaveBeenLastCalledWith(BOOK, []);
    expect(await call('PUT', `/${BOOK}/locks`, { lockedFields: ['nope'] })).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect(store.setLocks).toHaveBeenCalledTimes(2);
  });

  it('corrects the play order through the store', async () => {
    const { call, store } = await mount();
    expect((await call('PUT', `/${BOOK}/play-order`, { libraryFileIds: [FILE, FILE_2] })).status).toBe(200);
    expect(store.setPlayOrder).toHaveBeenCalledWith(BOOK, [FILE, FILE_2]);
    expect(await call('PUT', `/${BOOK}/play-order`, { libraryFileIds: [] })).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect(store.setPlayOrder).toHaveBeenCalledTimes(1);
  });

  it('starts the book\'s rescan when the play order is corrected (#408 review)', async () => {
    // The chapters were built in the order that played, so the
    // correction starts the book's rescan: the read step rebuilds the
    // chapters in the order that plays now.
    const { call, rescan, libraryScanTrigger } = await mount();
    rescan.rescanTarget = vi.fn(async () => ({ rootFolderId: 'root-1', folder: 'Author/Book' }));
    expect((await call('PUT', `/${BOOK}/play-order`, { libraryFileIds: [FILE] })).status).toBe(200);
    expect(rescan.rescanTarget).toHaveBeenCalledWith(BOOK);
    // The book's folder is rescanned the way the rescan route rescans it.
    expect(libraryScanTrigger.scanFolder).toHaveBeenCalledWith('root-1', 'Author/Book');
    expect(libraryScanTrigger.scan).not.toHaveBeenCalled();
  });

  it('rescans the whole folder for a loose file\'s book, and not a locked-chapters book (#408 review)', async () => {
    const { call, rescan, libraryScanTrigger } = await mount();
    rescan.rescanTarget = vi.fn(async () => ({ rootFolderId: 'root-2', folder: '' }));
    expect((await call('PUT', `/${BOOK}/play-order`, { libraryFileIds: [FILE] })).status).toBe(200);
    // A loose file's book sits in the root folder itself: the whole
    // folder's scan is its rescan.
    expect(libraryScanTrigger.scan).toHaveBeenCalledWith('root-2');
    expect(libraryScanTrigger.scanFolder).not.toHaveBeenCalled();

    // A book whose chapters a person locked keeps them: no rescan to
    // rebuild what the read step would leave alone anyway.
    server?.close();
    const second = await mount();
    second.rescan.rescanTarget = vi.fn(async () => ({ rootFolderId: 'root-3', folder: 'Book' }));
    second.store.setPlayOrder = vi.fn(async () => ({ ...BOOK_ROW, lockedFields: ['chapters'] }));
    expect((await second.call('PUT', `/${BOOK}/play-order`, { libraryFileIds: [FILE] })).status).toBe(200);
    expect(second.store.setPlayOrder).toHaveBeenCalledWith(BOOK, [FILE]);
    expect(second.rescan.rescanTarget).not.toHaveBeenCalled();
    expect(second.libraryScanTrigger.scan).not.toHaveBeenCalled();
    expect(second.libraryScanTrigger.scanFolder).not.toHaveBeenCalled();
  });

  it('answers a NUL character with a 400, not a 500 (#408 review)', async () => {
    // The NUL is the byte sequence the Postgres text type rejects: the
    // gate refuses it as an invalid request, the way the list query
    // refuses one in `q` — the store never sees it.
    const { call, store } = await mount();
    for (const body of [
      { title: `Bad${'\u0000'}Title` },
      { tags: [`Bad${'\u0000'}Tag`] },
      { genres: [`Bad${'\u0000'}Genre`] },
    ]) {
      expect(await call('PUT', `/${BOOK}`, body)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    for (const body of [{ from: 'old', to: `new${'\u0000'}` }, { from: `old${'\u0000'}`, to: 'new' }]) {
      expect(await call('POST', '/tags/rename', body)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    expect(
      await call('POST', '/batch', { bookIds: [BOOK], set: { title: `Bad${'\u0000'}Title` } }),
    ).toEqual({ status: 400, body: { error: 'invalid_request' } });
    // The added values carry the same rule (#408 review): a NUL in an
    // added tag, genre, author or narrator is refused at the gate too,
    // the way a set value is — the store never sees it.
    for (const add of [
      { tags: [`Bad${'\u0000'}Tag`] },
      { genres: [`Bad${'\u0000'}Genre`] },
      { authors: [`Bad${'\u0000'}Author`] },
      { narrators: [`Bad${'\u0000'}Narrator`] },
    ]) {
      expect(await call('POST', '/batch', { bookIds: [BOOK], add })).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    expect(store.editBook).not.toHaveBeenCalled();
    expect(store.renameTags).not.toHaveBeenCalled();
    expect(store.batchEdit).not.toHaveBeenCalled();
  });

  it('clears the publish date with nulls together (#408 review)', async () => {
    // A wrong date clears: the date and its precision are one value, and
    // both nulls together are that value's clearing (#596, #408 review).
    const { call, store } = await mount();
    expect(await call('PUT', `/${BOOK}`, { publishDate: null, publishPrecision: null })).toEqual({
      status: 200,
      body: BOOK_ROW,
    });
    expect(store.editBook).toHaveBeenCalledWith(BOOK, { publishDate: null, publishPrecision: null });
  });

  it('batch-edits and answers the count', async () => {
    const { call, store } = await mount();
    const request = { bookIds: [BOOK, BOOK_2], set: { language: 'en' }, add: { tags: ['x'] } };
    expect(await call('POST', '/batch', request)).toEqual({ status: 200, body: { updated: 2 } });
    expect(store.batchEdit).toHaveBeenCalledWith(request);
  });

  it('refuses a batch that names no field, exceeds the cap, or carries extras', async () => {
    const { call, store } = await mount();
    for (const body of [
      { bookIds: [BOOK] },
      { bookIds: [BOOK], set: {} },
      { bookIds: [BOOK], add: {} },
      { bookIds: [], set: { title: 'x' } },
      {
        bookIds: Array.from({ length: AUDIOBOOK_BATCH_EDIT_LIMIT + 1 }, () => BOOK),
        set: { title: 'x' },
      },
      { bookIds: [BOOK], set: { title: 'x', extra: 1 } },
      { bookIds: ['not-a-uuid'], set: { title: 'x' } },
    ]) {
      expect(await call('POST', '/batch', body)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    expect(store.batchEdit).not.toHaveBeenCalled();
  });

  it('maps an unknown book in a batch to 404', async () => {
    const { call, store } = await mount();
    store.batchEdit = vi.fn(async () => {
      throw new ManagementError(404, 'book_not_found');
    });
    expect(await call('POST', '/batch', { bookIds: [BOOK], set: { title: 'x' } })).toEqual({
      status: 404,
      body: { error: 'book_not_found' },
    });
  });

  it('renames and removes the credits, and maps their unknowns', async () => {
    const { call, store } = await mount();
    expect(await call('PUT', `/authors/${AUTHOR}`, { name: 'New Name' })).toEqual({
      status: 200,
      body: ENTITY,
    });
    expect(store.renameAuthor).toHaveBeenCalledWith(AUTHOR, { name: 'New Name' });
    expect(await call('DELETE', `/authors/${AUTHOR}`)).toEqual({ status: 204, body: null });
    expect(store.deleteAuthor).toHaveBeenCalledWith(AUTHOR);

    expect(store.renameNarrator).not.toHaveBeenCalled();
    expect(await call('PUT', `/narrators/${NARRATOR}`, { name: 'New Name', sortName: null })).toEqual({
      status: 200,
      body: ENTITY,
    });
    expect(store.renameNarrator).toHaveBeenCalledWith(NARRATOR, { name: 'New Name', sortName: null });
    expect(await call('DELETE', `/narrators/${NARRATOR}`)).toEqual({ status: 204, body: null });

    expect(await call('PUT', `/series/${SERIES}`, { name: 'New Name' })).toEqual({
      status: 200,
      body: ENTITY,
    });
    expect(store.renameSeries).toHaveBeenCalledWith(SERIES, { name: 'New Name' });
    expect(await call('DELETE', `/series/${SERIES}`)).toEqual({ status: 204, body: null });

    for (const [path, rename, remove] of [
      [`/authors/${AUTHOR}`, 'renameAuthor', 'deleteAuthor'],
      [`/narrators/${NARRATOR}`, 'renameNarrator', 'deleteNarrator'],
      [`/series/${SERIES}`, 'renameSeries', 'deleteSeries'],
    ] as const) {
      // eslint-disable-next-line security/detect-object-injection -- the key is one of the three fixed method names in the tuple above
      store[rename] = vi.fn(async () => {
        throw new ManagementError(404, 'not_found');
      });
      // eslint-disable-next-line security/detect-object-injection -- the key is one of the three fixed method names in the tuple above
      store[remove] = vi.fn(async () => {
        throw new ManagementError(404, 'not_found');
      });
      expect(await call('PUT', path, { name: 'New Name' })).toEqual({
        status: 404,
        body: { error: 'not_found' },
      });
      expect(await call('DELETE', path)).toEqual({ status: 404, body: { error: 'not_found' } });
    }
    expect(await call('PUT', `/authors/not-a-uuid`, { name: 'x' })).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
  });

  it('renames and removes tags and genres library-wide', async () => {
    const { call, store } = await mount();
    expect(await call('POST', '/tags/rename', { from: 'old', to: 'new' })).toEqual({
      status: 200,
      body: { updated: 1 },
    });
    expect(store.renameTags).toHaveBeenCalledWith('old', 'new');
    expect(await call('POST', '/tags/remove', { value: 'old' })).toEqual({
      status: 200,
      body: { updated: 1 },
    });
    expect(store.removeTag).toHaveBeenCalledWith('old');
    expect(await call('POST', '/genres/rename', { from: 'old', to: 'new' })).toEqual({
      status: 200,
      body: { updated: 1 },
    });
    expect(store.renameGenres).toHaveBeenCalledWith('old', 'new');
    expect(await call('POST', '/genres/remove', { value: 'old' })).toEqual({
      status: 200,
      body: { updated: 1 },
    });
    expect(store.removeGenre).toHaveBeenCalledWith('old');

    for (const body of [{}, { from: 'old' }, { from: 'old', to: '' }, { from: 'old', to: 'new', extra: 1 }]) {
      expect(await call('POST', '/tags/rename', body)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    expect(await call('POST', '/tags/remove', {})).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect(store.renameTags).toHaveBeenCalledTimes(1);
    expect(store.removeTag).toHaveBeenCalledTimes(1);
  });
});

describe('the scan and edit routers together (#408)', () => {
  /**
   * setupAudiobooks mounts the scan router first and the edit router at
   * the same prefix: the edit router's PUT /:bookId would swallow the
   * scan's PUT /settings if the order ever changed. This pins the order
   * the way the setup applies it.
   */
  it('keeps the settings route with the scan router', async () => {
    const rootFolderStore = { list: async () => [] as RootFolderRow[] };
    const trigger = {
      scan: vi.fn(async (id: string) => `job-${id}`),
      scanFolder: vi.fn(async (_id: string, folder: string) => `job-${folder}`),
    };
    const settingsStore = {
      get: vi.fn(async () => DEFAULT_AUDIOBOOK_SETTINGS),
      set: vi.fn(async (_settings: AudiobookSettings) => {}),
    };
    const scanStore: Pick<AudiobookScanStore, 'rescanTarget'> = {
      rescanTarget: vi.fn(async () => null),
    };
    const editStore: Pick<AudiobookEditStore, 'editBook' | 'setLocks' | 'batchEdit'> = {
      editBook: vi.fn(async () => BOOK_ROW),
      setLocks: vi.fn(async () => BOOK_ROW),
      batchEdit: vi.fn(async () => ({ updated: 1 })),
    };
    const app = express();
    app.use(express.json());
    app.use(
      audiobookScanRoutes({ rootFolderStore, libraryScanTrigger: trigger, settings: settingsStore, store: scanStore }),
    );
    app.use(
      audiobookEditRoutes({
        store: editStore as AudiobookEditStore,
        rescan: scanStore,
        libraryScanTrigger: trigger,
      }),
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server!.once('listening', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(url + path, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: (await response.json()) as unknown };
    };

    // The settings route answers through the scan router, not as a book
    // id the edit router would reject.
    expect(await call('GET', '/settings')).toEqual({
      status: 200,
      body: DEFAULT_AUDIOBOOK_SETTINGS,
    });
    expect(settingsStore.get).toHaveBeenCalled();
    expect(editStore.editBook).not.toHaveBeenCalled();

    // The edit routes still answer beside them.
    expect((await call('PUT', `/${BOOK}`, { title: 'x' })).status).toBe(200);
    expect(editStore.editBook).toHaveBeenCalledWith(BOOK, { title: 'x' });
    expect((await call('PUT', `/${BOOK}/locks`, { lockedFields: [] })).status).toBe(200);
    expect(editStore.setLocks).toHaveBeenCalledWith(BOOK, []);
    expect((await call('POST', '/batch', { bookIds: [BOOK], set: { title: 'x' } })).status).toBe(200);
    expect(editStore.batchEdit).toHaveBeenCalled();

    // And the scan routes still answer: a folderless scan reports so.
    expect(await call('POST', '/scan', {})).toEqual({
      status: 404,
      body: { error: 'no_root_folder' },
    });
  });
});