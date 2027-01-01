/** The mailer and its settings (issue #442), against a real SMTP server on this computer. */
import { createServer, type AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import express from 'express';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { EMAIL_SETTINGS_DTO, type EmailSettingsRequest } from '@mediarr/shared';
import { oneLine, sendEmail, type EmailMessage, type MailServer } from './mailer.js';
import { emailRoutes } from './routes.js';
import { createEmailService } from './service.js';
import type { StoredEmailSettings } from './settings.js';
import {
  friendlyAnswer,
  MAIL_PASSWORD,
  startMailServer,
  startScriptedServer,
  type TestMailServer,
  untrustedCertificate,
} from './test-mail-server.js';

const KEY = 'a'.repeat(64);
let closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closers.map((close) => close()));
  closers = [];
});

async function mailServer(options?: Parameters<typeof startMailServer>[0]): Promise<TestMailServer> {
  const server = await startMailServer(options);
  closers.push(server.close);
  return server;
}

async function scriptedServer(answer: Parameters<typeof startScriptedServer>[0]) {
  const server = await startScriptedServer(answer);
  closers.push(server.close);
  return server;
}

const at = (port: number, changes: Partial<MailServer> = {}): MailServer => ({
  host: '127.0.0.1',
  port,
  encryption: 'none',
  username: null,
  password: null,
  sender: 'mediarr@example.com',
  ...changes,
});
const MESSAGE: EmailMessage = { to: 'anna@example.com', subject: 'Hello', text: 'A text' };

const attached = (content: Buffer, filename = 'book.epub'): EmailMessage => ({
  ...MESSAGE,
  attachment: {
    filename,
    contentType: 'application/epub+zip',
    size: content.length,
    content: Readable.from([content]),
  },
});

describe('sendEmail', () => {
  it('signs in and hands over the message with its file', async () => {
    const server = await mailServer();
    const content = Buffer.from(Array.from({ length: 100_000 }, (_, i) => i % 251));
    await sendEmail(at(server.port, { username: 'me', password: MAIL_PASSWORD }), attached(content));
    const [message] = server.messages;
    expect(message).toMatchObject({
      from: 'mediarr@example.com',
      to: ['anna@example.com'],
      user: 'me',
    });
    const [, body] = message!.raw.split(/filename=.*\r\n\r\n/);
    expect(Buffer.from(body!.split('\r\n--')[0]!, 'base64').equals(content)).toBe(true);
  });

  it('lets no line break in a title or a name start a header', async () => {
    const server = await mailServer();
    const evil = 'Title\r\nBcc: victim@example.com\r\n\r\nbody\u2028x';
    await sendEmail(at(server.port), {
      ...attached(Buffer.from('x'), `${evil}.epub`),
      subject: evil,
    });
    const [message] = server.messages;
    expect(message!.to).toEqual(['anna@example.com']);
    const [headers] = message!.raw.split('\r\n\r\n');
    expect(headers).toContain('Subject: Title Bcc: victim@example.com body x');
    expect(message!.raw).not.toMatch(/^Bcc:/im);
  });

  it('takes one address and no list', async () => {
    const server = await mailServer();
    const to = 'anna@example.com, victim@example.com';
    await expect(sendEmail(at(server.port), { ...MESSAGE, to })).rejects.toMatchObject({
      code: 'recipient_refused',
    });
    expect(server.messages).toEqual([]);
  });

  it('says what went wrong, and whether to try again', async () => {
    const cases = [
      [{ refuse: { at: 'from', code: 550 } }, { code: 'sender_refused', isTemporary: false }],
      [{ refuse: { at: 'to', code: 550 } }, { code: 'recipient_refused', isTemporary: false }],
      [{ refuse: { at: 'to', code: 451 } }, { code: 'recipient_refused', isTemporary: true }],
      [{ refuse: { at: 'data', code: 554 } }, { code: 'refused', isTemporary: false }],
      [{ refuse: { at: 'data', code: 552 } }, { code: 'too_large', isTemporary: false }],
    ] as const;
    for (const [options, error] of cases) {
      const server = await mailServer(options);
      await expect(sendEmail(at(server.port), MESSAGE)).rejects.toMatchObject({
        ...error,
        message: error.code,
      });
    }
    const signIn = await mailServer();
    await expect(
      sendEmail(at(signIn.port, { username: 'me', password: 'wrong' }), MESSAGE),
    ).rejects.toMatchObject({ code: 'sign_in_failed', isTemporary: false });
  });

  it('does not send what the server says is too large', async () => {
    const server = await mailServer({ size: 50_000 });
    await expect(
      sendEmail(at(server.port), attached(Buffer.alloc(60_000))),
    ).rejects.toMatchObject({ code: 'too_large' });
    expect(server.messages).toEqual([]);
  });

  it('tells a server that is not there', async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
    const { port } = taken.address() as AddressInfo;
    await new Promise((resolve) => taken.close(resolve));
    await expect(sendEmail(at(port), MESSAGE)).rejects.toMatchObject({
      code: 'unreachable',
      isTemporary: true,
    });
  });

  it('never goes on without the encryption that was asked for', async () => {
    const plain = await mailServer();
    const signIn = { username: 'me', password: MAIL_PASSWORD };
    await expect(
      sendEmail(at(plain.port, { encryption: 'starttls', ...signIn }), MESSAGE),
    ).rejects.toMatchObject({ code: 'encryption_failed' });

    const certificate = untrustedCertificate();
    const startTls = await mailServer({ ...certificate, disabledCommands: [] });
    const tls = await mailServer({ ...certificate, secure: true });
    await expect(
      sendEmail(at(startTls.port, { encryption: 'starttls', ...signIn }), MESSAGE),
    ).rejects.toMatchObject({ code: 'encryption_failed' });
    await expect(
      sendEmail(at(tls.port, { encryption: 'tls', ...signIn }), MESSAGE),
    ).rejects.toMatchObject({ code: 'encryption_failed' });
    expect([plain, startTls, tls].flatMap(({ messages }) => messages)).toEqual([]);
  });

  it('says so when it does not know who signed the certificate', async () => {
    const certificate = untrustedCertificate('unknown CA');
    const startTls = await mailServer({ ...certificate, disabledCommands: [] });
    const tls = await mailServer({ ...certificate, secure: true });
    for (const [{ port }, encryption] of [[startTls, 'starttls'], [tls, 'tls']] as const) {
      await expect(sendEmail(at(port, { encryption }), MESSAGE)).rejects.toMatchObject({
        code: 'encryption_failed',
        isTemporary: false,
      });
    }
  });

  it('tries again later when the server is too busy to begin', async () => {
    for (const [greeting, isTemporary] of [['421 Too many connections', true], ['554 Go away', false]] as const) {
      const server = await scriptedServer(() => greeting);
      await expect(sendEmail(at(server.port), MESSAGE)).rejects.toMatchObject({
        code: 'failed',
        isTemporary,
      });
    }
  });

  it('does not try again when the server may have taken the message', async () => {
    const content = Buffer.alloc(300_000, 'x');
    const hangsUpAt = (at: string) =>
      scriptedServer((line) => (line.startsWith(at) ? 'hang up' : friendlyAnswer(line)));

    const atTheEnd = await hangsUpAt('.');
    await expect(sendEmail(at(atTheEnd.port), attached(content))).rejects.toMatchObject({
      code: 'unconfirmed',
      isTemporary: false,
    });
    // However small the file is, and read long before.
    const before = await hangsUpAt('RCPT TO');
    await expect(sendEmail(at(before.port), attached(Buffer.from('x')))).rejects.toMatchObject({
      code: 'unreachable',
      isTemporary: true,
    });
    // An answer leaves nothing open.
    const busy = await mailServer({ refuse: { at: 'data', code: 451 } });
    await expect(sendEmail(at(busy.port), attached(content))).rejects.toMatchObject({
      code: 'refused',
      isTemporary: true,
    });
  });

  it('ends at once when it is stopped', async () => {
    for (const [silentAt, error] of [
      ['EHLO', { code: 'failed', isTemporary: true }],
      ['.', { code: 'unconfirmed', isTemporary: false }],
    ] as const) {
      const stop = new AbortController();
      const server = await scriptedServer((line) => {
        if (!line.startsWith(silentAt)) return friendlyAnswer(line);
        setTimeout(() => stop.abort());
        return null;
      });
      await expect(
        sendEmail(at(server.port), attached(Buffer.from('a book')), stop.signal),
      ).rejects.toMatchObject(error);
    }
  });
});

describe('oneLine', () => {
  it('keeps letters of every language and cuts between characters', () => {
    expect(oneLine('  Žluťoučký\tkůň\u0000 \n 馬 ')).toBe('Žluťoučký kůň 馬');
    expect(oneLine('📚📚📚', 2)).toBe('📚📚');
  });
});

describe('the settings', () => {
  let http: Server;
  let base: string;
  let stored: StoredEmailSettings | null = null;

  async function start(credentialKey: string | undefined = KEY): Promise<void> {
    stored = null;
    const app = express();
    app.use(express.json());
    app.use(
      emailRoutes(
        createEmailService({
          credentialKey,
          store: {
            get: async () => stored,
            set: async (settings) => void (stored = settings),
            clear: async () => void (stored = null),
          },
        }),
      ),
    );
    http = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => http.once('listening', resolve));
    closers.push(() => new Promise((resolve) => http.close(() => resolve())));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  }
  async function call(method: string, path: string, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    expect(text).not.toContain(MAIL_PASSWORD);
    return { status: res.status, body: text === '' ? null : (JSON.parse(text) as unknown) };
  }
  const request = (port: number, changes: Partial<EmailSettingsRequest> = {}) => ({
    ...{ host: '127.0.0.1', port, encryption: 'none', username: 'me', password: MAIL_PASSWORD },
    ...{ sender: 'mediarr@example.com', maxAttachmentMb: 25 },
    ...changes,
  });

  it('keeps the password encrypted and never shows it', async () => {
    await start();
    const shown = EMAIL_SETTINGS_DTO.parse(request(2525));
    expect(await call('GET', '/settings')).toEqual({ status: 200, body: { settings: null } });
    expect(await call('PUT', '/settings', request(2525))).toEqual({
      status: 200,
      body: { settings: shown },
    });
    expect(JSON.stringify(stored)).not.toContain(MAIL_PASSWORD);
    expect(await call('GET', '/settings')).toEqual({ status: 200, body: { settings: shown } });
    expect((await call('DELETE', '/settings')).status).toBe(204);
    expect(stored).toBeNull();
  });

  it('sends a kept password to no other server, and not without encryption', async () => {
    await start();
    await call('PUT', '/settings', request(465, { encryption: 'tls' }));
    const before = stored!.password;
    const kept = (changes: object) => ({
      ...request(465, { encryption: 'tls', password: undefined }),
      ...changes,
    });
    for (const change of [
      { host: 'evil.example.com' },
      { port: 466 },
      { username: 'other' },
      { encryption: 'none' },
    ]) {
      for (const [method, path] of [['PUT', '/settings'], ['POST', '/test']] as const) {
        expect(await call(method, path, kept(change))).toEqual({
          status: 400,
          body: { error: 'credential_required' },
        });
      }
    }
    expect((await call('PUT', '/settings', kept({ sender: 'new@example.com' }))).status).toBe(200);
    expect(stored).toMatchObject({ sender: 'new@example.com', password: before });
    // Without a user there is nothing to sign in with.
    await call('PUT', '/settings', kept({ username: null }));
    expect(stored!.password).toBeNull();
  });

  it('tests settings with a message to the sender, saved or not', async () => {
    await start();
    const server = await mailServer();
    expect(await call('POST', '/test', request(server.port))).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(stored).toBeNull();
    await call('PUT', '/settings', request(server.port));
    await call('POST', '/test', request(server.port, { password: undefined }));
    expect(server.messages.map(({ to, user }) => [to, user])).toEqual([
      [['mediarr@example.com'], 'me'],
      [['mediarr@example.com'], 'me'],
    ]);
    const wrong = request(server.port, { password: 'wrong' });
    expect((await call('POST', '/test', wrong)).body).toEqual({
      ok: false,
      reason: 'sign_in_failed',
    });
  });

  it('refuses what is no server or no address', async () => {
    await start();
    for (const change of [
      { host: 'http://mail.example.com/' },
      { host: '' },
      { port: 0 },
      { sender: 'a@example.com, b@example.com' },
      { sender: 'a@example.com\r\nBcc: b@example.com' },
      { sender: 'Name <a@example.com>' },
      { maxAttachmentMb: 0 },
    ]) {
      expect((await call('PUT', '/settings', { ...request(25), ...change })).status).toBe(400);
    }
  });

  it('needs the key for a password only', async () => {
    await start('');
    expect(await call('PUT', '/settings', request(25))).toEqual({
      status: 503,
      body: { error: 'credential_key_required' },
    });
    const open = request(25, { username: null, password: undefined });
    expect((await call('PUT', '/settings', open)).status).toBe(200);
  });

  it('says when a password was saved with another key', async () => {
    await start('b'.repeat(64));
    await call('PUT', '/settings', request(25));
    const saved = stored;
    await start();
    stored = saved;
    const kept = request(25, { password: undefined });
    expect((await call('POST', '/test', kept)).body).toEqual({
      ok: false,
      reason: 'password_unreadable',
    });
  });
});
