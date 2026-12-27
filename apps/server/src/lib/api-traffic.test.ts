import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express, { type Request, type Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createApiTrafficMetrics,
  latencyPercentilesMs,
  type ApiTrafficMetrics,
} from './api-traffic.js';

/**
 * The API-traffic aggregates (#266) at two seams: the counting, error
 * classification, rate window and ring behaviour run against the middleware
 * directly with fake requests — the response 'close' event is the counting
 * trigger, so emitting it by hand keeps the tests deterministic — and the
 * endpoint labels run over real HTTP, because `req.route` only exists
 * after the router has matched. An abandoned request gets its own
 * real-HTTP test too: only a real dropped connection shows what 'close'
 * does when 'finish' never comes.
 */

describe('latencyPercentilesMs (#266)', () => {
  it('reads zeros over an empty ring', () => {
    expect(latencyPercentilesMs([])).toEqual({ p50Ms: 0, p95Ms: 0, p99Ms: 0 });
  });

  it('takes the nearest-rank value of the sorted samples', () => {
    // Nearest-rank: the value at ceil(q * n) of the sorted samples.
    expect(latencyPercentilesMs([3, 1, 4, 1, 5])).toEqual({
      // sorted [1,1,3,4,5]: p50 index ceil(2.5)-1 = 2, p95/p99 index 4.
      p50Ms: 3,
      p95Ms: 5,
      p99Ms: 5,
    });
    expect(latencyPercentilesMs([1, 2, 3, 4])).toEqual({
      // sorted [1,2,3,4]: p50 index 1, p95/p99 index 3.
      p50Ms: 2,
      p95Ms: 4,
      p99Ms: 4,
    });
    const hundred = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(latencyPercentilesMs(hundred)).toEqual({ p50Ms: 50, p95Ms: 95, p99Ms: 99 });
  });
});

interface DrivenRequest {
  url: string;
  /** The matched route pattern; absent models an unmatched request. */
  route?: string;
  status?: number;
}

/** Drives requests through the middleware and completes their responses. */
function drive(metrics: ApiTrafficMetrics, requests: DrivenRequest[]): void {
  for (const request of requests) {
    const req = {
      url: request.url,
      method: 'GET',
      originalUrl: request.url.split('?')[0],
      route: request.route === undefined ? undefined : { path: request.route },
    } as unknown as Request;
    const res = Object.assign(new EventEmitter(), { statusCode: request.status ?? 200 }) as Response;
    let routed = false;
    metrics.middleware(req, res, () => {
      routed = true;
    });
    expect(routed).toBe(true);
    // A real completed response emits 'finish' and then 'close'; the
    // middleware counts on the latter, which fires exactly once either
    // way — completion included.
    res.emit('finish');
    res.emit('close');
  }
}

describe('api traffic metrics — counting (#266)', () => {
  it('counts every request but health, and nothing before the first', () => {
    const metrics = createApiTrafficMetrics();
    expect(metrics.snapshot()).toEqual({
      requestsPerMinute: 0,
      totalRequests: 0,
      errorRate: null,
      latency: { p50Ms: 0, p95Ms: 0, p99Ms: 0 },
      topEndpoints: [],
    });
    drive(metrics, [
      { url: '/api/v1/stats/system', route: '/' },
      { url: '/api/v1/health' },
      { url: '/api/v1/auth/login', route: '/' },
    ]);
    const snapshot = metrics.snapshot();
    // Health stays out, the same as pino-http's access log (#99).
    expect(snapshot.totalRequests).toBe(2);
    expect(snapshot.errorRate).toBe(0);
  });

  it('counts 5xx as errors and leaves 4xx out of the error rate', () => {
    const metrics = createApiTrafficMetrics();
    drive(metrics, [
      { url: '/api/v1/boom', route: '/', status: 500 },
      { url: '/api/v1/nope', status: 404 },
      { url: '/api/v1/auth/login', route: '/', status: 401 },
      { url: '/api/v1/ok', route: '/' },
    ]);
    const snapshot = metrics.snapshot();
    expect(snapshot.totalRequests).toBe(4);
    expect(snapshot.errorRate).toBeCloseTo(0.25, 10);
    // The 500 is the only error; the 4xx are client behavior.
    const byEndpoint = new Map(snapshot.topEndpoints.map((entry) => [entry.endpoint, entry]));
    expect(byEndpoint.get('GET /api/v1/boom')).toEqual({
      endpoint: 'GET /api/v1/boom',
      requests: 1,
      errors: 1,
    });
    // The unmatched request keys under the catch-all bucket, not its URL.
    expect(byEndpoint.get('GET *')).toEqual({
      endpoint: 'GET *',
      requests: 1,
      errors: 0,
    });
  });

  it('caps topEndpoints at ten, busiest first', () => {
    const metrics = createApiTrafficMetrics();
    const requests: DrivenRequest[] = [];
    // Twelve distinct route patterns — one parameterized label would
    // aggregate every value under a single endpoint.
    for (let index = 0; index < 12; index += 1) {
      requests.push({ url: `/api/v1/e${index}`, route: `/api/v1/e${index}` });
    }
    // The busiest endpoint gets extra traffic so the order is deterministic.
    requests.push({ url: '/api/v1/e0', route: '/api/v1/e0' });
    drive(metrics, requests);
    const { topEndpoints } = metrics.snapshot();
    expect(topEndpoints).toHaveLength(10);
    expect(topEndpoints[0]).toEqual({
      endpoint: 'GET /api/v1/e0',
      requests: 2,
      errors: 0,
    });
    // Busiest first: the request counts never decrease down the list —
    // the sequence equals its own descending sort, checked without
    // indexing the array.
    const counts = topEndpoints.map((entry) => entry.requests);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
  });

  it('counts the rate window on the injected clock, inclusively', () => {
    let clock = 1_000;
    const metrics = createApiTrafficMetrics({ now: () => clock });
    drive(metrics, [
      { url: '/api/v1/a', route: '/' },
      { url: '/api/v1/b', route: '/' },
    ]);
    expect(metrics.snapshot().requestsPerMinute).toBe(2);
    // Exactly one window old: still inside (the bound is inclusive).
    clock = 61_000;
    expect(metrics.snapshot().requestsPerMinute).toBe(2);
    // A moment past it: out.
    clock = 61_001;
    expect(metrics.snapshot().requestsPerMinute).toBe(0);
  });

  it('keeps the ring bounded — the oldest samples are overwritten', () => {
    const metrics = createApiTrafficMetrics();
    const requests: DrivenRequest[] = [];
    for (let index = 0; index < 4_101; index += 1) {
      requests.push({ url: '/api/v1/x', route: '/' });
    }
    drive(metrics, requests);
    const snapshot = metrics.snapshot();
    expect(snapshot.totalRequests).toBe(4_101);
    // The rate window counts the retained samples only — the ring is a
    // bounded memory, not a history (#515 owns history).
    expect(snapshot.requestsPerMinute).toBe(4_096);
  });

  it('counts a request the client abandons — close without finish', () => {
    const metrics = createApiTrafficMetrics();
    const req = {
      url: '/api/v1/slow',
      method: 'GET',
      originalUrl: '/api/v1/slow',
      route: { path: '/api/v1/slow' },
    } as unknown as Request;
    const res = Object.assign(new EventEmitter(), { statusCode: 200 }) as Response;
    metrics.middleware(req, res, () => {});
    // The client gave up before the handler answered: 'finish' never
    // fires, 'close' does — and the request still counts, its sample the
    // time the client waited before leaving. A 'finish'-only trigger
    // counted nothing here, quietly flattering the percentiles.
    res.emit('close');
    const snapshot = metrics.snapshot();
    expect(snapshot.totalRequests).toBe(1);
    expect(snapshot.topEndpoints).toEqual([
      { endpoint: 'GET /api/v1/slow', requests: 1, errors: 0 },
    ]);
  });
});

const servers: Server[] = [];

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

/** Serves the routes the label tests need and answers with their base URL. */
async function mount(): Promise<{ base: string; metrics: ApiTrafficMetrics }> {
  const metrics = createApiTrafficMetrics();
  const app = express();
  app.use(metrics.middleware);
  // The system mount goes first, the same order setupStats uses (#266):
  // the fixed path claims the word before the parameterized mount.
  const system = express.Router();
  system.get('/', (_req, res) => void res.json({ ok: true }));
  app.use('/api/v1/stats/system', system);
  const stats = express.Router();
  stats.get('/overview', (_req, res) => void res.json({ ok: true }));
  stats.get('/:module', (_req, res) => void res.json({ ok: true }));
  app.use('/api/v1/stats', stats);
  app.get('/api/v1/health', (_req, res) => void res.json({ status: 'ok' }));
  app.get('/api/v1/tv/series/:id', (_req, res) => void res.json({ ok: true }));
  app.get('/api/v1/tv/metadata/refresh', (_req, res) => void res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, metrics };
}

describe('api traffic metrics — endpoint labels (#266)', () => {
  it('recovers the mount prefix from the original URL and the route pattern', async () => {
    const { base, metrics } = await mount();
    const get = (path: string) => fetch(base + path);

    await get('/api/v1/stats/tv');
    await get('/api/v1/stats/tv');
    await get('/api/v1/stats/overview');
    await get('/api/v1/stats/system');
    await get('/api/v1/tv/series/123');
    await get('/api/v1/tv/metadata/refresh');
    await get('/api/v1/health');
    const notFound = await get('/api/v1/nope');
    await notFound.arrayBuffer();

    const { totalRequests, topEndpoints } = metrics.snapshot();
    // Health stays out; everything else counts, matched or not — the six
    // routes plus the unmatched request.
    expect(totalRequests).toBe(7);
    const byEndpoint = new Map(topEndpoints.map((entry) => [entry.endpoint, entry]));
    // Parameterized routes aggregate under one pattern label, not per value.
    expect(byEndpoint.get('GET /api/v1/stats/:module')?.requests).toBe(2);
    expect(byEndpoint.get('GET /api/v1/stats/overview')?.requests).toBe(1);
    // A route at its mount root labels at the mount path.
    expect(byEndpoint.get('GET /api/v1/stats/system')?.requests).toBe(1);
    // Deeper mounts and literal tails restore their prefixes too.
    expect(byEndpoint.get('GET /api/v1/tv/series/:id')?.requests).toBe(1);
    expect(byEndpoint.get('GET /api/v1/tv/metadata/refresh')?.requests).toBe(1);
    // Unmatched requests collapse into one bucket.
    expect(byEndpoint.get('GET *')?.requests).toBe(1);
    expect(byEndpoint.size).toBe(6);
  });
});

describe('api traffic metrics — abandoned requests (#266)', () => {
  it('counts a request the client gives up on, over real HTTP', async () => {
    const metrics = createApiTrafficMetrics();
    const app = express();
    app.use(metrics.middleware);
    app.get('/api/v1/slow', (_req, res) => {
      // Answers only while the client is still there; the route's own
      // close listener is handler hygiene, not what is under test.
      const timer = setTimeout(() => res.json({ ok: true }), 500);
      res.on('close', () => clearTimeout(timer));
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    servers.push(server);
    const { port } = server.address() as AddressInfo;

    const controller = new AbortController();
    const pending = fetch(`http://127.0.0.1:${port}/api/v1/slow`, {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    let rejected = false;
    try {
      await pending;
    } catch {
      rejected = true;
    }
    expect(rejected).toBe(true);

    // The server observes the dropped connection asynchronously; a
    // bounded poll beats a fixed sleep.
    const deadline = Date.now() + 2_000;
    while (metrics.snapshot().totalRequests === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const snapshot = metrics.snapshot();
    // The abandoned request counts — the real dropped connection is what
    // fires the middleware's 'close' listener without a 'finish'.
    expect(snapshot.totalRequests).toBe(1);
    expect(snapshot.topEndpoints).toEqual([
      { endpoint: 'GET /api/v1/slow', requests: 1, errors: 0 },
    ]);
    // An abandoned request is client behavior, not a server error.
    expect(snapshot.errorRate).toBe(0);
  });
});