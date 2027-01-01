/** Sending books (issue #442): real files, a real mail server, and Postgres, as in CI. */
import { mkdir, mkdtemp, realpath, rm, truncate, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema } from '@mediarr/db';
import {
  EREADER_LIMIT_PER_USER,
  EREADER_SEND_LIMIT,
  type BookSendingDto,
  type EreaderDto,
  type EreadersDto,
  type SharedEreaderDto,
} from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import { createEmailService } from '../email/service.js';
import { createEmailSettingsStore } from '../email/settings.js';
import {
  friendlyAnswer,
  startMailServer,
  startScriptedServer,
  type TestMailServer,
} from '../email/test-mail-server.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createMediaFileAccess } from '../media-files/access.js';
import { createFsGate } from '../media-files/fs-gate.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { bookSendingRoutes, ereaderRoutes, sharedEreaderRoutes } from './routes.js';
import { bookFilename, createBookSender, SendStopped, type BookSenderDeps } from './send.js';
import { createEreaderStore } from './store.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

const databaseUrl = process.env.TEST_DATABASE_URL;
const NOWHERE = '00000000-0000-4000-8000-000000000001';
const TITLE = 'A Book\r\nBcc: victim@example.com';

describe('bookFilename', () => {
  it('is one a mail program can save', () => {
    expect(bookFilename('What? / Why: "1"', 'Ann\nAuthor', 'epub')).toBe('What Why 1 - Ann Author.epub');
    expect(bookFilename('x'.repeat(500), 'y', 'pdf')).toHaveLength(124);
  });
});

describe.skipIf(databaseUrl === undefined)('sending books', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let store: ReturnType<typeof createEreaderStore>;
  let email: ReturnType<typeof createEmailService>;
  let run: ReturnType<typeof createBookSender>;
  let sender: BookSenderDeps;
  let mail: TestMailServer;
  let http: Server;
  let base: string;
  let folder: string;
  let bookId: string;
  let anna: string;
  let ben: string;
  let allowed = true;
  let queued: string[] = [];
  const editions = new Map<string, string>();
  const warn = vi.fn();

  async function call<T>(user: string | null, method: string, path: string, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(user === null ? {} : { 'x-user': user }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text === '' ? null : JSON.parse(text)) as T };
  }
  const addOwn = async (user: string, address: string) =>
    (await call<EreaderDto>(user, 'POST', '/ereaders', { name: 'Mine', address })).body;
  const addShared = async (changes: { everyone: boolean; userIds: string[] }, address = 'all@example.com') =>
    (await call<SharedEreaderDto>(anna, 'POST', '/shared', { name: 'Living room', address, ...changes })).body;
  const send = (user: string, edition: string, ereaderId: string) =>
    call<{ id?: string; error?: string }>(user, 'POST', '/sending', {
      editionId: editions.get(edition) ?? edition,
      ereaderId,
    });
  const sending = async (user: string) =>
    (await call<BookSendingDto>(user, 'GET', `/sending/${bookId}`)).body;
  const useMailServer = (port: number, maxAttachmentMb = 1) =>
    email.save({
      ...{ host: '127.0.0.1', port, encryption: 'none', username: null },
      ...{ sender: 'mediarr@example.com', maxAttachmentMb },
    });

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    const { db } = database;
    mail = await startMailServer();
    folder = await realpath(await mkdtemp(join(tmpdir(), 'mediarr-secret-place-')));
    const root = join(folder, 'books');
    await mkdir(root);
    await writeFile(join(root, 'Book.EPUB'), '0123456789');
    await writeFile(join(root, 'Book.mobi'), 'mobi');
    await writeFile(join(root, 'Book.pdf'), '');
    await truncate(join(root, 'Book.pdf'), 1_000_001);

    const names = ['anna', 'ben'].map((username) => ({ username, passwordHash: '' }));
    [anna, ben] = (await db.insert(schema.users).values(names).returning()).map(({ id }) => id) as [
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
      .values({ authorId: author!.id, title: TITLE })
      .returning();
    bookId = row!.id;
    const files = { 'Book.mobi': 4, 'Book.pdf': 1_000_001, 'Book.EPUB': 10, 'gone.epub': 1, 'lost.epub': 1 };
    for (const [path, size] of Object.entries(files)) {
      const [libraryFile] = await db
        .insert(schema.libraryFiles)
        .values({
          ...{ rootFolderId: rootFolder!.id, module: 'books', path, size, modifiedAt: new Date(0) },
          ...{ inode: path, device: '1', goneAt: path === 'gone.epub' ? new Date() : null },
        })
        .returning();
      const [edition] = await db
        .insert(schema.bookEditions)
        .values({ bookId, libraryFileId: libraryFile!.id })
        .returning();
      editions.set(path, edition!.id);
    }

    store = createEreaderStore(db);
    email = createEmailService({ store: createEmailSettingsStore(db) });
    sender = {
      store,
      email,
      access: createMediaFileAccess({
        rootFolderStore: createRootFolderStore(db),
        gate: createFsGate(),
      }),
      logger: { warn },
    };
    run = createBookSender(sender);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const userId = req.headers['x-user'];
      if (typeof userId === 'string') req.session = { userId, role: 'user' } as SessionData;
      next();
    });
    app.use('/ereaders', ereaderRoutes({ store, email }));
    app.use('/shared', sharedEreaderRoutes(store));
    app.use(
      '/sending',
      bookSendingRoutes({
        store,
        email,
        mayOpenModule: async () => allowed,
        enqueue: async (id) => void queued.push(id),
        isQueued: async (id) => queued.includes(id),
      }),
    );
    http = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => http.once('listening', resolve));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  }, 60_000);

  beforeEach(async () => {
    await database.db.delete(schema.ereaders);
    await database.db.delete(schema.ereaderSends);
    await useMailServer(mail.port);
    mail.messages.length = 0;
    queued = [];
    allowed = true;
    warn.mockClear();
  });

  afterAll(async () => {
    http?.closeAllConnections();
    await new Promise<void>((resolve) => (http ? http.close(() => resolve()) : resolve()));
    await mail?.close();
    if (folder) await rm(folder, { recursive: true, force: true });
    await database?.close();
  });

  it('sends the file to the e-reader and says so', async () => {
    const { id } = await addOwn(anna, 'anna@example.com');
    expect((await send(anna, 'Book.EPUB', id)).status).toBe(202);
    expect((await sending(anna)).sends).toMatchObject([
      { ereaderName: 'Mine', format: 'epub', status: 'sending', reason: null },
    ]);
    await run(queued[0]!, false);
    expect(mail.messages).toHaveLength(1);
    const [{ to, raw }] = mail.messages as [TestMailServer['messages'][0]];
    expect(to).toEqual(['anna@example.com']);
    expect(raw).toContain(Buffer.from('0123456789').toString('base64'));
    expect(raw).toContain('Content-Type: application/epub+zip');
    expect(raw).not.toMatch(/^Bcc:/im);
    expect(raw).not.toContain('secret-place');
    expect((await sending(anna)).sends[0]).toMatchObject({ status: 'sent', reason: null });
    expect((await sending(ben)).sends).toEqual([]);

    // The same job again, as after a restart.
    await run(queued[0]!, false);
    expect(mail.messages).toHaveLength(1);
  });

  it('lists what can be sent, and no address of a shared e-reader', async () => {
    await addShared({ everyone: true, userIds: [] }, 'secret@kindle.com');
    await addOwn(anna, 'anna@example.com');
    const list = await sending(anna);
    expect(list.sender).toBe('mediarr@example.com');
    expect(list.ereaders).toMatchObject([
      { name: 'Mine', shared: false, isKindle: false },
      { name: 'Living room', shared: true, isKindle: true },
    ]);
    expect(list.editions.map(({ format }) => format)).toEqual(['epub', 'epub', 'pdf', 'mobi']);
    expect(JSON.stringify(list)).not.toMatch(/secret|anna@/);
    expect((await call(anna, 'GET', `/sending/${NOWHERE}`)).status).toBe(404);
    expect((await call(anna, 'GET', '/sending/x')).status).toBe(404);
  });

  it('sends only to the e-readers that a user may use', async () => {
    const own = await addOwn(anna, 'anna@example.com');
    const forAnna = await addShared({ everyone: false, userIds: [anna, NOWHERE] });
    const forAll = await addShared({ everyone: true, userIds: [anna] });
    expect(forAnna.userIds).toEqual([anna]);
    expect(forAll.userIds).toEqual([]);
    for (const { id } of [own, forAnna, { id: NOWHERE }]) {
      expect(await send(ben, 'Book.EPUB', id)).toEqual({
        status: 404,
        body: { error: 'ereader_gone' },
      });
    }
    for (const { id } of [own, forAnna, forAll]) {
      expect((await send(anna, 'Book.EPUB', id)).status).toBe(202);
    }
    // Never an address.
    expect((await send(anna, 'Book.EPUB', 'ben@example.com')).status).toBe(400);

    // Taken away while the send waits.
    await call(anna, 'PUT', `/shared/${forAnna.id}`, {
      ...{ name: 'Living room', address: 'all@example.com', everyone: false, userIds: [ben] },
    });
    await run(queued[1]!, false);
    expect(mail.messages).toEqual([]);
    expect((await sending(anna)).sends[1]).toMatchObject({ status: 'failed', reason: 'ereader_gone' });
  });

  it('keeps the e-readers of users apart, and shared ones with the admins', async () => {
    const own = await addOwn(anna, 'anna@example.com');
    const shared = await addShared({ everyone: true, userIds: [] });
    const change = { name: 'Stolen', address: 'ben@example.com' };
    for (const { id } of [own, shared]) {
      expect((await call(ben, 'PUT', `/ereaders/${id}`, change)).status).toBe(404);
      expect((await call(ben, 'DELETE', `/ereaders/${id}`)).status).toBe(404);
    }
    const sharing = { ...change, everyone: true, userIds: [] };
    expect((await call(ben, 'PUT', `/shared/${own.id}`, sharing)).status).toBe(404);
    expect((await call(ben, 'DELETE', `/shared/${own.id}`)).status).toBe(404);
    expect((await call<EreadersDto>(ben, 'GET', '/ereaders')).body.ereaders).toEqual([]);
    expect((await call<EreadersDto>(anna, 'GET', '/ereaders')).body.ereaders).toEqual([own]);
    expect((await call(anna, 'GET', '/shared')).body).toEqual([shared]);
    expect((await call(anna, 'PUT', `/ereaders/${own.id}`, change)).body).toEqual({
      id: own.id,
      ...change,
    });
    expect((await call(anna, 'DELETE', `/ereaders/${own.id}`)).status).toBe(204);
  });

  it('is for signed-in users who may see books', async () => {
    const { id } = await addOwn(anna, 'anna@example.com');
    expect((await call(null, 'GET', '/ereaders')).status).toBe(401);
    expect((await call(null, 'GET', `/sending/${bookId}`)).status).toBe(401);
    expect((await call(null, 'POST', '/sending', {})).status).toBe(401);
    allowed = false;
    expect((await call(anna, 'GET', `/sending/${bookId}`)).status).toBe(404);
    expect((await send(anna, 'Book.EPUB', id)).status).toBe(404);
  });

  it('refuses what the e-reader cannot take before it is sent', async () => {
    const kindle = await addOwn(anna, 'anna@Kindle.com');
    const other = await addOwn(anna, 'anna@example.com');
    const error = async (edition: string, id: string) => (await send(anna, edition, id)).body.error;
    expect(await error('Book.mobi', kindle.id)).toBe('format_not_supported');
    expect(await error('Book.mobi', other.id)).toBeUndefined();
    expect(await error('Book.pdf', other.id)).toBe('too_large');
    expect(await error('gone.epub', other.id)).toBe('file_gone');
    await email.remove();
    expect(await error('Book.EPUB', other.id)).toBe('not_configured');
    expect(queued).toHaveLength(1);
  });

  it('looks again when the file is sent: it may have grown or gone', async () => {
    const { id } = await addOwn(anna, 'anna@example.com');
    await database.db
      .update(schema.libraryFiles)
      .set({ size: 5 })
      .where(eq(schema.libraryFiles.path, 'Book.pdf'));
    await send(anna, 'Book.pdf', id);
    await send(anna, 'lost.epub', id);
    for (const sendId of queued) await run(sendId, false);
    expect(mail.messages).toEqual([]);
    expect((await sending(anna)).sends.map(({ reason }) => reason)).toEqual([
      'file_unreachable',
      'too_large',
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret-place|@/);
  });

  it('tries again only when that can help, and then says why it failed', async () => {
    const { id } = await addOwn(anna, 'anna@example.com');
    const busy = await startMailServer({ refuse: { at: 'data', code: 451 } });
    const strict = await startMailServer({ refuse: { at: 'to', code: 550 } });
    try {
      await useMailServer(busy.port);
      await send(anna, 'Book.EPUB', id);
      await expect(run(queued[0]!, false)).rejects.toMatchObject({ code: 'refused' });
      expect((await sending(anna)).sends[0]!.status).toBe('sending');
      // It answered, so the book is not there yet: the next try sends it again.
      expect(await store.pending(queued[0]!)).toMatchObject({ isHandedOver: false });
      await run(queued[0]!, true);
      expect((await sending(anna)).sends[0]).toMatchObject({ status: 'failed', reason: 'refused' });

      await useMailServer(strict.port);
      await send(anna, 'Book.EPUB', id);
      await run(queued[1]!, false);
      expect((await sending(anna)).sends[0]!.reason).toBe('recipient_refused');
    } finally {
      await Promise.all([busy.close(), strict.close()]);
    }
  });

  it('sends no book twice when its database is gone for a moment', async () => {
    const { id } = await addOwn(anna, 'anna@example.com');
    const down = async () => Promise.reject(new Error('no database'));

    // After it was sent: the next try only stores that.
    await send(anna, 'Book.EPUB', id);
    const finish = vi.fn(store.finish).mockImplementationOnce(down);
    const first = createBookSender({ ...sender, store: { ...store, finish } });
    await expect(first(queued[0]!, false)).rejects.toThrow('no database');
    expect(mail.messages).toHaveLength(1);
    await first(queued[0]!, false);
    expect(mail.messages).toHaveLength(1);
    expect((await sending(anna)).sends[0]).toMatchObject({ status: 'sent', reason: null });

    // Before its end was sent: the mail server gets nothing, and the next try all of it.
    await send(anna, 'Book.EPUB', id);
    const handOver = vi.fn(store.handOver).mockImplementationOnce(down);
    const second = createBookSender({ ...sender, store: { ...store, handOver } });
    await expect(second(queued[1]!, false)).rejects.toThrow('no database');
    expect(mail.messages).toHaveLength(1);
    await second(queued[1]!, false);
    expect(mail.messages).toHaveLength(2);
    expect((await sending(anna)).sends[0]).toMatchObject({ status: 'sent', reason: null });
  });

  it('does not send again what the mail server may have, as after a crash', async () => {
    const { id } = await addOwn(anna, 'anna@example.com');
    await send(anna, 'Book.EPUB', id);
    await store.handOver(queued[0]!);
    expect((await sending(anna)).sends[0]).toMatchObject({ status: 'sending', reason: null });
    await run(queued[0]!, false);
    expect(mail.messages).toEqual([]);
    const unconfirmed = { status: 'failed', reason: 'unconfirmed' };
    expect((await sending(anna)).sends[0]).toMatchObject(unconfirmed);
    // Over is over.
    await run(queued[0]!, false);
    expect((await sending(anna)).sends[0]).toMatchObject(unconfirmed);
  });

  it.each([
    ['takes its time', false],
    ['fails late', true],
  ])('sends it later when Mediarr is stopped before the end and the database %s', async (_, fails) => {
    const { id } = await addOwn(anna, 'anna@example.com');
    const stop = new AbortController();
    // Once the mail server waits for the book, and the end of it was read ahead.
    const reached = new Set<'server' | 'end'>();
    const reach = (what: 'server' | 'end') => {
      if (reached.add(what).size === 2) setTimeout(() => stop.abort());
    };
    const silent = await startScriptedServer((line) => {
      if (line !== 'DATA') return friendlyAnswer(line);
      reach('server');
      return null;
    });
    try {
      await useMailServer(silent.port);
      await send(anna, 'Book.EPUB', id);
      // Also on the last try: it did not fail.
      // The database takes its time to store that the mail server may have it.
      const store: typeof sender.store = {
        ...sender.store,
        async handOver(sendId) {
          reach('end');
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (fails) throw new Error('no database');
          await sender.store.handOver(sendId);
        },
      };
      await expect(
        createBookSender({ ...sender, store, signal: stop.signal })(queued[0]!, true),
      ).rejects.toBeInstanceOf(SendStopped);
      expect((await sending(anna)).sends[0]!.status).toBe('sending');
      await new Promise((resolve) => setTimeout(resolve, 200));
      await useMailServer(mail.port);
      await run(queued[0]!, true);
      expect(mail.messages).toHaveLength(1);
      expect((await sending(anna)).sends[0]!.status).toBe('sent');
    } finally {
      await silent.close();
    }
  });

  it('sends only so many, also at once and through an e-reader added again', async () => {
    const { id } = await addOwn(anna, 'anna@example.com');
    const all = await Promise.all(
      Array.from({ length: EREADER_SEND_LIMIT.perHour + 5 }, () => send(anna, 'Book.EPUB', id)),
    );
    expect(all.filter(({ status }) => status === 202)).toHaveLength(EREADER_SEND_LIMIT.perHour);
    await call(anna, 'DELETE', `/ereaders/${id}`);
    const again = await addOwn(anna, 'anna@example.com');
    expect(await send(anna, 'Book.EPUB', again.id)).toEqual({
      status: 429,
      body: { error: 'send_limit_reached' },
    });
    const others = await addOwn(ben, 'ben@example.com');
    expect((await send(ben, 'Book.EPUB', others.id)).status).toBe(202);

    // An hour later there is room again. What still waits behind other books goes
    // on, and what has no job any more counts as failed.
    await database.db
      .update(schema.ereaderSends)
      .set({ createdAt: new Date(Date.now() - 61 * 60_000) });
    expect((await sending(anna)).sends[0]).toMatchObject({ status: 'sending', reason: null });
    queued = [];
    expect((await sending(anna)).sends[0]).toMatchObject({ status: 'failed', reason: 'interrupted' });
    expect((await send(anna, 'Book.EPUB', again.id)).status).toBe(202);
  });

  it('takes one address, and only so many e-readers', async () => {
    for (const address of ['x', 'a@example.com,b@example.com', 'a@example.com\nBcc: b@example.com']) {
      expect((await call(anna, 'POST', '/ereaders', { name: 'x', address })).status).toBe(400);
    }
    for (let i = 0; i < EREADER_LIMIT_PER_USER; i += 1) await addOwn(anna, `a${i}@example.com`);
    const more = { name: 'x', address: 'more@example.com' };
    expect((await call(anna, 'POST', '/ereaders', more)).status).toBe(409);
    expect((await call(ben, 'POST', '/ereaders', more)).status).toBe(201);
  });
});
