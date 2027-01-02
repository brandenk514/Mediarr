/** Real files over real HTTP, with the request log and the traffic figures in front. */
import { randomBytes } from 'node:crypto';
import { fstatSync } from 'node:fs';
import {
  mkdtemp,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { get as httpGet, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import cookieParser from 'cookie-parser';
import express from 'express';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE, type PlaybackPreferences } from '@mediarr/shared';
import { requireAuth } from '../auth/middleware.js';
import {
  bumpAuthEpoch,
  createSession,
  destroySession,
  type SessionStore,
} from '../auth/sessions.js';
import type { FileDetails } from '../library-details/details.js';
import { createApiTrafficMetrics } from '../lib/api-traffic.js';
import { createRequestLogging } from '../lib/request-logging.js';
import { createMediaFileAccess } from '../media-files/access.js';
import { createFsGate } from '../media-files/fs-gate.js';
import { ConversionError, type Conversion } from './conversions.js';
import { playbackRoutes } from './routes.js';
import { createPlaybackService } from './service.js';
import { createPlaybackSessions } from './sessions.js';
import { createSubtitleReader } from './subtitles.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

const TITLE = '00000000-0000-4000-8000-000000000001';
const SIZE = 3 * 1024 * 1024 + 7;
const CONTENT = randomBytes(SIZE);
/** Larger than what the sockets on the way hold, so a stream of it has to wait. */
const LARGE = 200 * 1024 * 1024;

let folder: string;
let film: string;
let server: Server;
let base: string;
let store: SessionStore;
let lines: string[];
let allowed: boolean;
let conversion: Conversion;
let preferences: Map<string, PlaybackPreferences>;
let traffic: ReturnType<typeof createApiTrafficMetrics>;

/** Part of a conversion; as slow as asked, so that a stream of it stays open. */
function segment(size: number, delayMs = 0) {
  return {
    size,
    modifiedAt: new Date(0),
    async read(target: Buffer, position: number) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return CONTENT.copy(target, 0, position % CONTENT.length);
    },
    close: vi.fn(async () => undefined),
  };
}

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'mediarr-secret-place-')));
  film = join(folder, 'Film.mp4');
  await writeFile(film, CONTENT);
  allowed = true;
  preferences = new Map();
  conversion = {
    startMs: 0,
    playlist: async () => '#EXTM3U\n',
    open: async (name) => (name === '0.m4s' ? segment(CONTENT.length) : null),
    stop: vi.fn(),
  };
  lines = [];
  const entries = new Map<string, string>();
  store = {
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => void entries.set(key, value),
    del: async (key) => void entries.delete(key),
  };
  const access = createMediaFileAccess({
    rootFolderStore: {
      list: async () => [{ id: 'r', moduleId: 'movies', path: folder, createdAt: new Date(0) }],
    },
    gate: createFsGate(),
  });
  const details = {
    ...{ container: 'mp4', durationMs: 1000, bitRate: 1, audio: [], subtitles: [], tags: null },
    video: {
      ...{ index: 0, codec: 'h264', width: 2, height: 2, pixelFormat: 'yuv420p' },
      ...{ bitDepth: 8, hdr: null, dolbyVision: null },
    },
  } as unknown as FileDetails;
  const sessions = createPlaybackSessions();
  const mayOpenModule = async () => allowed;
  const logger = pino(
    { level: 'info' },
    new Writable({
      write(chunk, _encoding, callback) {
        lines.push(String(chunk));
        callback();
      },
    }),
  );
  traffic = createApiTrafficMetrics();
  const app = express();
  app.use(createRequestLogging(logger));
  app.use(traffic.middleware);
  app.use(cookieParser());
  app.use(express.json());
  app.use(
    '/api/v1/playback',
    requireAuth(store),
    playbackRoutes({
      service: createPlaybackService({
        store: {
          files: async () => [
            {
              ...{ id: 'f', rootPath: folder, path: 'Film.mp4', size: 0, modifiedAt: new Date(0) },
              ...{ inode: '1', device: '1', gone: false },
            },
          ],
          audiobook: async () => null,
          nextEpisode: async (id) => (id === TITLE ? { episode: null, skipped: 0 } : null),
        },
        reader: { read: async () => ({ details }), details: async () => ({ details }) },
        details: { files: async () => new Map() },
        progress: { title: async () => null },
        access,
        sessions,
        conversions: { start: async () => conversion },
        preferences: { get: async (userId) => preferences.get(userId) ?? {} },
        mayOpenModule,
      }),
      sessions,
      access,
      subtitles: createSubtitleReader({ access }),
      preferences: { update: async (userId, changes) => void preferences.set(userId, changes) },
      mayOpenModule,
      logger,
      recheckMs: 20,
      recheckTimeoutMs: 200,
    }),
  );
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(folder, { recursive: true, force: true });
});

async function signIn(userId = 'anna') {
  const { token } = await createSession(store, {
    ...{ userId, username: userId, role: 'user' as const, epoch: '0' },
  });
  return { token, cookie: `${SESSION_COOKIE}=${token}` };
}

function call(method: string, path: string, cookie?: string, body?: unknown) {
  return fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function start(
  cookie: string,
  more: object = {},
): Promise<{ id: string; streamUrl: string }> {
  const res = await call('POST', '/api/v1/playback/sessions', cookie, {
    title: { type: 'movie', id: TITLE },
    formats: [{ container: 'mp4', video: [{ codec: 'h264', maxBitDepth: 8 }], audio: ['aac'] }],
    ...more,
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; streamUrl: string };
}

function stream(url: string, cookie: string, headers: Record<string, string> = {}, method = 'GET') {
  return fetch(base + url, { method, headers: { cookie, ...headers } });
}

/** A client that takes the headers and then nothing, like a paused player. */
function paused(url: string, cookie: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    httpGet(base + url, { headers: { cookie } }, (res) => {
      res.on('error', () => undefined);
      resolve(res);
    }).on('error', reject);
  });
}

/** Whether this process has the film open. By inode: macOS lists open files in /dev/fd without their paths. */
async function isOpen(): Promise<boolean> {
  const { dev, ino } = await stat(film);
  return (await readdir('/dev/fd')).some((fd) => {
    try {
      const open = fstatSync(Number(fd));
      return open.dev === dev && open.ino === ino;
    } catch {
      return false; // Closed since it was listed.
    }
  });
}

const closes = (res: IncomingMessage) =>
  new Promise<void>((resolve) => res.once('close', () => resolve()).resume());

describe('streaming', () => {
  it.each([
    ['the start', 'bytes=0-99', 0, 99],
    ['the middle', 'bytes=1048570-2097160', 1_048_570, 2_097_160],
    ['the end', 'bytes=-7', SIZE - 7, SIZE - 1],
    ['everything from a point on', 'bytes=3000000-', 3_000_000, SIZE - 1],
    ['more than there is', 'bytes=3145730-99999999', 3_145_730, SIZE - 1],
    ['more from the end than there is', 'bytes=-99999999', 0, SIZE - 1],
    ['exactly all from the end', `bytes=-${SIZE}`, 0, SIZE - 1],
  ])('sends %s', async (_name, range, from, to) => {
    const { cookie } = await signIn();
    const res = await stream((await start(cookie)).streamUrl, cookie, { range });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes ${from}-${to}/${SIZE}`);
    expect(res.headers.get('content-length')).toBe(String(to - from + 1));
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.equals(CONTENT.subarray(from, to + 1))).toBe(true);
  });

  it.each<[string, Record<string, string>]>([
    ['no range', {}],
    ['another unit', { range: 'lines=1-2' }],
    ['several parts', { range: 'bytes=0-1,9-10' }],
  ])(
    'sends the whole file for %s',
    async (_name, headers) => {
      const { cookie } = await signIn();
      const res = await stream((await start(cookie)).streamUrl, cookie, headers);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('video/mp4');
      expect(res.headers.get('accept-ranges')).toBe('bytes');
      expect(res.headers.get('x-accel-buffering')).toBe('no');
      expect(Buffer.from(await res.arrayBuffer()).equals(CONTENT)).toBe(true);
    },
  );

  it.each([`bytes=${SIZE}-`, 'bytes=-0'])('answers 416 for a part with nothing in it: %s', async (range) => {
    const { cookie } = await signIn();
    const { streamUrl } = await start(cookie);
    const res = await stream(streamUrl, cookie, { range });
    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe(`bytes */${SIZE}`);
  });

  it('sends a part only of the version the client knows', async () => {
    const { cookie } = await signIn();
    const { streamUrl } = await start(cookie);
    const head = await stream(streamUrl, cookie, {}, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe(String(SIZE));
    const etag = head.headers.get('etag')!;
    const part = (condition: string) =>
      stream(streamUrl, cookie, { range: 'bytes=0-9', 'if-range': condition });
    expect((await part(etag)).status).toBe(206);
    expect((await part('"other"')).status).toBe(200);
    expect((await stream(streamUrl, cookie, { 'if-none-match': etag, 'cache-control': 'max-age=0' })).status).toBe(304);
  });

  it('refuses a file that was replaced since playing started', async () => {
    const { cookie } = await signIn();
    const { streamUrl } = await start(cookie);
    await utimes(film, 1, 1);
    const res = await stream(streamUrl, cookie);
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({ error: 'file_changed' });
  });

  it('tells a user nothing about a file that is gone', async () => {
    const { cookie } = await signIn();
    const { streamUrl } = await start(cookie);
    await rm(film);
    const res = await stream(streamUrl, cookie);
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: 'file_unreachable' });
  });
});

describe('who may stream', () => {
  it('turns signed-out callers away', async () => {
    const { cookie } = await signIn();
    const { id, streamUrl } = await start(cookie);
    expect((await call('GET', streamUrl)).status).toBe(401);
    expect((await call('POST', '/api/v1/playback/sessions')).status).toBe(401);
    expect((await call('DELETE', `/api/v1/playback/sessions/${id}`)).status).toBe(401);
  });

  it('knows a session only for the user who started it', async () => {
    const { cookie } = await signIn();
    const { id, streamUrl } = await start(cookie);
    const other = (await signIn('ben')).cookie;
    expect((await stream(streamUrl, other)).status).toBe(404);
    expect((await call('POST', `/api/v1/playback/sessions/${id}/keep-alive`, other)).status).toBe(404);
    expect((await call('DELETE', `/api/v1/playback/sessions/${id}`, other)).status).toBe(404);
    expect((await call('POST', `/api/v1/playback/sessions/${id}/keep-alive`, cookie)).status).toBe(204);
  });

  it.each<[string, (who: { token: string; cookie: string; id: string }) => Promise<unknown>]>([
    ['signing out', ({ token }) => destroySession(store, token)],
    ['deleting the user', () => bumpAuthEpoch(store, 'anna')],
    ['losing the module', async () => (allowed = false)],
    ['ending the session', ({ cookie, id }) => call('DELETE', `/api/v1/playback/sessions/${id}`, cookie)],
  ])('stops a running stream after %s', async (_name, act) => {
    await truncate(film, LARGE);
    const { token, cookie } = await signIn();
    const { id, streamUrl } = await start(cookie);
    const res = await paused(streamUrl, cookie);
    expect(await isOpen()).toBe(true);
    // It survives the checks for as long as nothing changes.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await isOpen()).toBe(true);
    await act({ token, cookie, id });
    await vi.waitFor(async () => expect(await isOpen()).toBe(false));
    await closes(res);
    expect(res.complete).toBe(false);
    expect([401, 404]).toContain((await stream(streamUrl, cookie)).status);
  });
});

describe('the next episode', () => {
  it('is there for whoever may see the title', async () => {
    const path = (id: string) => `/api/v1/playback/episodes/${id}/next`;
    expect((await call('GET', path(TITLE))).status).toBe(401);
    const { cookie } = await signIn();
    const res = await call('GET', path(TITLE), cookie);
    expect(await res.json()).toEqual({ episode: null, skipped: 0 });
    expect((await call('GET', path(TITLE.replace(/1$/, '2')), cookie)).status).toBe(404);
    expect((await call('GET', path('nonsense'), cookie)).status).toBe(404);
    allowed = false;
    expect((await call('GET', path(TITLE), cookie)).status).toBe(404);
  });
});

describe('a check that gets no answer', () => {
  it.each<[string, SessionStore['get']]>([
    ['hangs', () => new Promise(() => undefined)],
    ['fails', async () => Promise.reject(new Error('Command timed out'))],
  ])('stops the stream when it %s for too long', async (_name, get) => {
    await truncate(film, LARGE);
    const { cookie } = await signIn();
    const res = await paused((await start(cookie)).streamUrl, cookie);
    store.get = get;
    // Reading on before it was stopped would get the whole film.
    await new Promise((resolve) => setTimeout(resolve, 600));
    await closes(res);
    expect(res.complete).toBe(false);
  });
});

describe('a check that gets no answer for a moment', () => {
  it('leaves the stream alone', async () => {
    await truncate(film, LARGE);
    const { cookie } = await signIn();
    const res = await paused((await start(cookie)).streamUrl, cookie);
    const { get } = store;
    const refused = vi.fn<SessionStore['get']>().mockRejectedValue(new Error('Command timed out'));
    store.get = refused;
    await vi.waitFor(() => expect(refused).toHaveBeenCalledTimes(2));
    store.get = get;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await isOpen()).toBe(true);
    res.destroy();
  });

  it('asks once more when the time is up', async () => {
    await truncate(film, LARGE);
    const { cookie } = await signIn();
    const res = await paused((await start(cookie)).streamUrl, cookie);
    const { get } = store;
    let skippedMs = 0;
    const now = performance.now.bind(performance);
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + skippedMs);
    try {
      store.get = async () => {
        // It fails, and is back before the next round, which comes after the limit.
        store.get = get;
        setTimeout(() => (skippedMs = 1_000), 0);
        throw new Error('no answer');
      };
      await vi.waitFor(() => expect(skippedMs).toBe(1_000));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await isOpen()).toBe(true);
    } finally {
      clock.mockRestore();
      res.destroy();
    }
  });
});

describe('what stays behind', () => {
  it('releases the file when the client leaves', async () => {
    await truncate(film, LARGE);
    const { cookie } = await signIn();
    const res = await paused((await start(cookie)).streamUrl, cookie);
    expect(await isOpen()).toBe(true);
    res.destroy();
    await vi.waitFor(async () => expect(await isOpen()).toBe(false));
  });

  it('logs no streams and no paths, and leaves streams out of the figures', async () => {
    await truncate(film, LARGE);
    const { cookie } = await signIn();
    const started = await start(cookie);
    expect(JSON.stringify(started)).not.toContain('Film');
    const res = await stream(started.streamUrl, cookie, { range: 'bytes=0-9' });
    expect(JSON.stringify([...res.headers])).not.toContain('Film');
    await res.arrayBuffer();
    const aborted = await paused(started.streamUrl, cookie);
    aborted.destroy();
    await vi.waitFor(async () => expect(await isOpen()).toBe(false));
    // A failure is logged, by its code only.
    await rm(film);
    await (await stream(started.streamUrl, cookie)).arrayBuffer();
    await vi.waitFor(() => expect(lines.join('')).toContain('file_not_found'));
    expect(lines).toHaveLength(2);
    expect(lines.join('')).not.toContain('secret-place');
    expect(traffic.snapshot().totalRequests).toBe(1);
  });
});

describe('a stream in segments', () => {
  /** This client plays H.264 in segments only. */
  const SEGMENTS = { formats: [], segments: { video: [{ codec: 'h264', maxBitDepth: 8 }], audio: [] } };

  it('delivers the playlist and its files, and nothing else', async () => {
    const { cookie } = await signIn();
    const { streamUrl } = await start(cookie, SEGMENTS);
    const playlist = await stream(streamUrl, cookie);
    expect(playlist.headers.get('content-type')).toContain('application/vnd.apple.mpegurl');
    expect(playlist.headers.get('cache-control')).toBe('private, no-store');
    expect(await playlist.text()).toBe('#EXTM3U\n');
    const file = (name: string) => stream(streamUrl.replace('index.m3u8', name), cookie);
    const segment = await file('0.m4s');
    expect(segment.headers.get('content-type')).toBe('video/mp4');
    expect(Buffer.from(await segment.arrayBuffer()).equals(CONTENT)).toBe(true);
    for (const name of ['1.m4s', '..%2F..%2FFilm.mp4', 'Film.mp4']) {
      expect((await file(name)).status).toBe(404);
    }
    // The file itself is not what this session is about.
    expect((await stream(streamUrl.replace('hls/index.m3u8', 'x'), cookie)).status).toBe(404);
  });

  it('is there for the user who started it, for as long as they may see the title', async () => {
    const anna = await signIn();
    const { streamUrl } = await start(anna.cookie, SEGMENTS);
    const ben = await signIn('ben');
    const urls = [streamUrl, streamUrl.replace('index.m3u8', '0.m4s')];
    for (const url of urls) {
      expect((await stream(url, ben.cookie)).status).toBe(404);
      expect((await fetch(base + url)).status).toBe(401);
    }
    allowed = false;
    for (const url of urls) expect((await stream(url, anna.cookie)).status).toBe(404);
  });

  it('ends the conversion with the session', async () => {
    const { cookie } = await signIn();
    const { id, streamUrl } = await start(cookie, SEGMENTS);
    await call('DELETE', `/api/v1/playback/sessions/${id}`, cookie);
    expect(conversion.stop).toHaveBeenCalledOnce();
    expect((await stream(streamUrl, cookie)).status).toBe(404);
  });

  it('keeps no more than some of its files open at once', async () => {
    const { cookie } = await signIn();
    const { streamUrl } = await start(cookie, SEGMENTS);
    const opened: ReturnType<typeof segment>[] = [];
    conversion.open = async () => {
      const file = segment(10 ** 12, 5);
      opened.push(file);
      return file;
    };
    const answers = [];
    for (let count = 0; count < 7; count += 1) {
      answers.push(await stream(streamUrl.replace('index.m3u8', '0.m4s'), cookie));
    }
    // The one that was idle longest, and that need not be the first.
    const closed = () => opened.filter(({ close }) => close.mock.calls.length > 0);
    await vi.waitFor(() => expect(closed()).toHaveLength(1));
    await Promise.all(answers.map((answer) => answer.body?.cancel().catch(() => undefined)));
    await vi.waitFor(() => {
      for (const file of opened) expect(file.close).toHaveBeenCalledOnce();
    });
  });

  it('says why there is no playlist', async () => {
    const { cookie } = await signIn();
    const { streamUrl } = await start(cookie, SEGMENTS);
    conversion.playlist = async () => null;
    expect((await stream(streamUrl, cookie)).status).toBe(503);
    conversion.playlist = async () => {
      throw new ConversionError('disk_full');
    };
    const full = await stream(streamUrl, cookie);
    expect(full.status).toBe(507);
    expect(await full.json()).toEqual({ error: 'disk_full' });
  });
});

describe('subtitles', () => {
  const NAME = 'Film.en.srt';
  async function startWithSubtitles(cookie: string) {
    await writeFile(join(folder, NAME), '1\n00:00:01,000 --> 00:00:02,000\n<b>Hi</b> <script>\n');
    const { id, subtitles } = (await start(cookie)) as unknown as { id: string; subtitles: { id: string }[] };
    return `/api/v1/playback/sessions/${id}/subtitles/${subtitles[0]!.id}`;
  }

  it('sends the text of a file next to the video, to its own user alone', async () => {
    const { cookie } = await signIn();
    const url = await startWithSubtitles(cookie);
    const res = await call('GET', `${url}?fromMs=5`, cookie);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      cues: [{ startMs: 1_000, endMs: 2_000, text: 'Hi <script>' }],
      untilMs: null,
    });
    const other = await signIn('ben');
    expect((await call('GET', url, other.cookie)).status).toBe(404);
    expect((await call('GET', url)).status).toBe(401);
    expect((await call('GET', url.replace(/[^/]+$/, 'file-0'), cookie)).status).toBe(404);
    expect((await call('GET', url.replace(/[^/]+$/, '..%2FFilm.mp4'), cookie)).status).toBe(404);
    expect((await call('GET', `${url}?fromMs=-1`, cookie)).status).toBe(400);
    allowed = false;
    expect((await call('GET', url, cookie)).status).toBe(404);
  });

  it('does not follow a link out of the media folder', async () => {
    const { cookie } = await signIn();
    const url = await startWithSubtitles(cookie);
    await rm(join(folder, NAME));
    await symlink('/etc/passwd', join(folder, NAME));
    const res = await call('GET', url, cookie);
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: 'file_unreachable' });
  });
});

describe('preferences', () => {
  it('keeps those of the signed-in user', async () => {
    const { cookie } = await signIn();
    const subtitles = { language: 'pt-BR', forced: false, hearingImpaired: false };
    const put = (body: unknown) => call('PUT', '/api/v1/playback/preferences', cookie, body);
    expect((await put({ subtitles, userId: 'ben' })).status).toBe(204);
    expect([...preferences]).toEqual([['anna', { subtitles }]]);
    expect((await put({ subtitles: { ...subtitles, language: '<b>' } })).status).toBe(400);
    expect((await put(null)).status).toBe(400);
  });
});
