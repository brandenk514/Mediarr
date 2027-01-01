// Requests while Redis is away (issue #751), over a small server that speaks
// enough of its protocol, so that it can be stopped and frozen.
import { once } from 'node:events';
import type { Server as HttpServer } from 'node:http';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { Redis } from 'ioredis';
import { pino } from 'pino';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import { SESSION_COOKIE } from '@mediarr/shared';
import { requireAuth } from '../auth/middleware.js';
import { createRedisSessionStore, createSession } from '../auth/sessions.js';
import { healthRoutes } from '../routes/health.js';
import { setupErrors } from '../setup/errors.js';
import { createRedisClient, createRequestRedis, RedisTimeoutError } from './redis.js';

const TIMEOUT_MS = 200;

class StandInRedis {
  private readonly data = new Map<string, string>();
  private readonly sockets = new Set<Socket>();
  private server: Server | undefined;
  private port = 0;
  private held: (() => void)[] | null = null;

  async start(): Promise<string> {
    this.server = createServer((socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
      socket.on('error', () => undefined);
      socket.on('data', (chunk) => {
        const read = () => this.read(socket, String(chunk));
        if (this.held) this.held.push(read);
        else read();
      });
    });
    this.server.listen(this.port, '127.0.0.1');
    await once(this.server, 'listening');
    this.port = (this.server.address() as AddressInfo).port;
    return `redis://127.0.0.1:${this.port}`;
  }

  async stop(): Promise<void> {
    const closed = new Promise((resolve) => this.server?.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }

  /** Accepts commands, but leaves them unanswered until it thaws. */
  freeze(): void {
    this.held = [];
  }

  thaw(): void {
    const held = this.held ?? [];
    this.held = null;
    for (const read of held) read();
  }

  /** Every command here is short, so each comes in one piece. */
  private read(socket: Socket, text: string): void {
    for (const command of text.split(/^\*\d+\r\n/m).slice(1)) {
      const [name = '', key = '', value = ''] = command.split('\r\n').filter((_, i) => i % 2 === 1);
      socket.write(this.answer(name.toLowerCase(), key, value));
    }
  }

  private answer(name: string, key: string, value: string): string {
    const text = (content: string) => `$${content.length}\r\n${content}\r\n`;
    switch (name) {
      case 'ping':
        return '+PONG\r\n';
      case 'info':
        return text('redis_version:8.0.0');
      case 'hello':
        return '%0\r\n';
      case 'get': {
        const stored = this.data.get(key);
        return stored === undefined ? '$-1\r\n' : text(stored);
      }
      case 'set':
        this.data.set(key, value);
        return '+OK\r\n';
      default:
        return '+OK\r\n';
    }
  }
}

let standIn: StandInRedis;
let redis: Redis;
let http: HttpServer;
let base: string;
let cookie: string;

beforeEach(async () => {
  standIn = new StandInRedis();
  redis = createRequestRedis(createRedisClient(await standIn.start()), TIMEOUT_MS);
  redis.on('error', () => undefined);
  const store = createRedisSessionStore(redis);
  const { token } = await createSession(store, {
    userId: 'u1',
    username: 'anna',
    role: 'user',
    epoch: '0',
  });
  cookie = `${SESSION_COOKIE}=${token}`;

  const app = express();
  app.use(cookieParser());
  const db = { execute: async () => [] } as unknown as MediarrDb;
  app.use('/health', healthRoutes({ db, redis, version: '0', startedAt: 0 }));
  app.get('/private', requireAuth(store), (req, res) => void res.json(req.session?.username));
  setupErrors(app, pino({ level: 'silent' }));
  http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterEach(async () => {
  redis.disconnect();
  http.closeAllConnections();
  await new Promise((resolve) => http.close(resolve));
  await standIn.stop();
});

async function get(path: string) {
  const res = await fetch(base + path, { headers: { cookie } });
  return { status: res.status, body: (await res.json()) as unknown };
}

it.each([
  {
    outage: 'stopped',
    begin: () => standIn.stop(),
    end: async () => void (await standIn.start()),
  },
  {
    outage: 'frozen',
    begin: async () => standIn.freeze(),
    end: async () => standIn.thaw(),
  },
])('answers 503 while Redis is $outage, and keeps the session', async ({ begin, end }) => {
  const signedIn = { status: 200, body: 'anna' };
  expect(await get('/private')).toEqual(signedIn);

  await begin();
  const [health, refused] = await Promise.all([get('/health'), get('/private')]);
  expect(health).toMatchObject({ status: 503, body: { checks: { database: 'up', redis: 'down' } } });
  expect(refused).toEqual({ status: 503, body: { error: 'redis_unavailable' } });

  await end();
  await expect.poll(() => get('/private'), { timeout: 4_000 }).toEqual(signedIn);
  expect(await get('/health')).toMatchObject({ status: 200, body: { status: 'ok' } });
});

it.each([
  { how: 'at once', isSlow: false },
  // Longer than the limit, which must not count for connecting again.
  { how: 'but slow to answer', isSlow: true },
])('still runs a command that timed out, once Redis is back $how', async ({ isSlow }) => {
  await standIn.stop();
  await once(redis, 'close');
  await expect(redis.set('auth-epoch:u1', '1')).rejects.toThrow(RedisTimeoutError);
  if (isSlow) standIn.freeze();
  await standIn.start();
  if (isSlow) {
    await new Promise((resolve) => setTimeout(resolve, 8 * TIMEOUT_MS));
    standIn.thaw();
  }
  await expect
    .poll(() => redis.get('auth-epoch:u1').catch(() => null), { timeout: 4_000 })
    .toBe('1');
});
