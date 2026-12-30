/** Real files over real HTTP, with the links between books and files in Postgres, as in CI. */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import { DEFAULT_READING_PREFERENCES, type ReadingBookDto } from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createMediaFileAccess } from '../media-files/access.js';
import { createFsGate } from '../media-files/fs-gate.js';
import { createProgressStore } from '../progress/store.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { readingRoutes } from './routes.js';
import { createReadingStore } from './store.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

const databaseUrl = process.env.TEST_DATABASE_URL;
const NOWHERE = '00000000-0000-4000-8000-000000000001';

describe.skipIf(databaseUrl === undefined)('reading books', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let server: Server;
  let base: string;
  let folder: string;
  let bookId: string;
  let anna: string;
  let ben: string;
  let allowed = true;
  const editions = new Map<string, string>();
  const warn = vi.fn();

  const call = (path: string, userId: string | null = anna, init: RequestInit = {}) =>
    fetch(`${base}/reading${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(userId === null ? {} : { 'x-user': userId }),
        ...init.headers,
      },
    });
  const file = (name: string, userId?: string | null, init?: RequestInit) =>
    call(`/editions/${editions.get(name)}/file`, userId, init);
  const book = async (userId: string) =>
    (await (await call(`/books/${bookId}`, userId)).json()) as ReadingBookDto;

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    const { db } = database;
    const outer = await realpath(await mkdtemp(join(tmpdir(), 'mediarr-secret-place-')));
    folder = outer;
    const root = join(outer, 'books');
    await mkdir(root);
    await writeFile(join(outer, 'outside.epub'), 'not yours');
    await writeFile(join(root, 'Book.EPUB'), '0123456789');
    await writeFile(join(root, 'Book.pdf'), '%PDF');
    await writeFile(join(root, 'Book.mobi'), 'mobi');
    await symlink(join(outer, 'outside.epub'), join(root, 'link.epub'));

    const users = ['anna', 'ben'].map((username) => ({ username, passwordHash: '' }));
    [anna, ben] = (await db.insert(schema.users).values(users).returning()).map(({ id }) => id) as [
      string,
      string,
    ];
    const [rootFolder] = await db
      .insert(schema.rootFolders)
      .values({ moduleId: 'books', path: root })
      .returning();
    const [author] = await db.insert(schema.bookAuthors).values({ name: 'Ann Author' }).returning();
    const [row] = await db
      .insert(schema.bookBooks)
      .values({ authorId: author!.id, title: 'A Book' })
      .returning();
    bookId = row!.id;
    const paths = ['Book.pdf', 'Book.EPUB', 'Book.mobi', 'link.epub', '../outside.epub', 'gone.epub', 'lost.epub'];
    for (const path of paths) {
      const [libraryFile] = await db
        .insert(schema.libraryFiles)
        .values({
          ...{ rootFolderId: rootFolder!.id, module: 'books', path, size: 1, modifiedAt: new Date(0) },
          ...{ inode: path, device: '1', goneAt: path === 'gone.epub' ? new Date() : null },
        })
        .returning();
      const [edition] = await db
        .insert(schema.bookEditions)
        .values({ bookId, libraryFileId: libraryFile!.id })
        .returning();
      editions.set(path, edition!.id);
    }
    // One that was never found on a disk.
    const [unlinked] = await db.insert(schema.bookEditions).values({ bookId, format: 'epub' }).returning();
    editions.set('unlinked', unlinked!.id);

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const userId = req.headers['x-user'];
      if (typeof userId === 'string') req.session = { userId, role: 'user' } as SessionData;
      next();
    });
    app.use(
      '/reading',
      readingRoutes({
        store: createReadingStore(db),
        progress: createProgressStore(db),
        access: createMediaFileAccess({
          rootFolderStore: createRootFolderStore(db),
          gate: createFsGate(),
        }),
        mayOpenModule: async () => allowed,
        logger: { warn },
      }),
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    if (folder) await rm(folder, { recursive: true, force: true });
    await database?.close();
  });

  it('sends the file of an edition, whole or in part, never as a page of the site', async () => {
    const whole = await file('Book.EPUB');
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-type')).toBe('application/epub+zip');
    expect(whole.headers.get('content-disposition')).toBe('attachment');
    expect(whole.headers.get('etag')).toBeTruthy();
    await expect(whole.text()).resolves.toBe('0123456789');

    const part = await file('Book.EPUB', anna, { headers: { range: 'bytes=2-4' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 2-4/10');
    await expect(part.text()).resolves.toBe('234');

    expect((await file('Book.pdf')).headers.get('content-type')).toBe('application/pdf');
  });

  it.each(['link.epub', '../outside.epub', 'lost.epub'])('refuses %s without naming a path', async (name) => {
    const res = await file(name);
    expect(res.status).toBe(503);
    expect(res.headers.get('content-disposition')).toBeNull();
    const text = await res.text();
    expect(text).not.toContain('secret-place');
    expect(text).not.toContain('not yours');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-place');
  });

  it.each(['Book.mobi', 'gone.epub', 'unlinked'])('has no file to read for %s', async (name) => {
    expect((await file(name)).status).toBe(404);
  });

  it('takes an id and never a path', async () => {
    for (const id of ['Book.EPUB', '..%2Foutside.epub', NOWHERE]) {
      expect((await call(`/editions/${id}/file`)).status).toBe(404);
      expect((await call(`/books/${id}`)).status).toBe(404);
    }
  });

  it('is for signed-in users who may see books', async () => {
    const settings = { method: 'PUT', body: JSON.stringify(DEFAULT_READING_PREFERENCES) };
    expect((await file('Book.EPUB', null)).status).toBe(401);
    expect((await call(`/books/${bookId}`, null)).status).toBe(401);
    expect((await call('/preferences', null, settings)).status).toBe(401);
    allowed = false;
    expect((await file('Book.EPUB')).status).toBe(404);
    expect((await call(`/books/${bookId}`)).status).toBe(404);
    allowed = true;
  });

  it('lists what can be read, EPUB first, and shows no user the place of another', async () => {
    const { db } = database;
    const position = { place: 'epub:v:3:120', fraction: 0.4 };
    await createProgressStore(db).report(anna, { type: 'book', id: bookId }, position, new Date());

    const own = await book(anna);
    expect(own).toMatchObject({ title: 'A Book', author: 'Ann Author', place: position.place });
    expect(own.fraction).toBeCloseTo(0.4);
    expect(own.editions.map(({ format }) => format)).toEqual(['epub', 'epub', 'epub', 'epub', 'pdf']);
    expect(own.editions.at(-1)!.id).toBe(editions.get('Book.pdf'));
    expect(JSON.stringify(own)).not.toContain('secret-place');
    await expect(book(ben)).resolves.toMatchObject({ place: null, fraction: null });
  });

  it('keeps the text settings of each user apart, and takes no others', async () => {
    const chosen = { theme: 'sepia', font: 'sans', size: 26, layout: 'scrolling' } as const;
    const save = (body: unknown) =>
      call('/preferences', anna, { method: 'PUT', body: JSON.stringify(body) });
    expect((await save(DEFAULT_READING_PREFERENCES)).status).toBe(204);
    expect((await save(chosen)).status).toBe(204);
    for (const change of [{ size: 12 }, { size: 400 }, { theme: 'pink' }, { font: undefined }]) {
      expect((await save({ ...chosen, ...change })).status).toBe(400);
    }
    expect((await book(anna)).preferences).toEqual(chosen);
    expect((await book(ben)).preferences).toEqual(DEFAULT_READING_PREFERENCES);

    // Saved by a later version, or damaged.
    await database.db
      .update(schema.userPreferences)
      .set({ value: { theme: 'pink' } })
      .where(eq(schema.userPreferences.userId, anna));
    expect((await book(anna)).preferences).toEqual(DEFAULT_READING_PREFERENCES);
  });
});
