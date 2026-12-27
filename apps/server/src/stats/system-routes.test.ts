import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { SYSTEM_STATS_RESPONSE_DTO, type SystemStatsResponseDto } from '@mediarr/shared';
import { systemStatsRoutes } from './system-routes.js';

/**
 * The system stats route's wire contract against a fake service (#266):
 * GET /stats/system answers the assembled reading, forwards a collector
 * fault to the error handler like every other route, and — mounted ahead of
 * the signed-in `/stats` router the same way setupStats does — the fixed
 * path claims the word "system" before the parameterized `/stats/:module`
 * mount can answer for it.
 */

const servers: Server[] = [];

/** Mounts the system router at its production prefix, optionally followed by a module router. */
async function mount(router: Router, then?: Router): Promise<string> {
  const app = express();
  app.use('/stats/system', router);
  if (then !== undefined) {
    app.use('/stats', then);
  }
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
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

function fakeService(overrides: { error?: Error; result?: SystemStatsResponseDto } = {}) {
  const state = { calls: 0 };
  return {
    state,
    async stats(): Promise<SystemStatsResponseDto> {
      state.calls += 1;
      if (overrides.error !== undefined) {
        throw overrides.error;
      }
      return overrides.result ?? emptyStats();
    },
  };
}

function emptyStats(): SystemStatsResponseDto {
  return {
    postgres: { databaseSizeBytes: 0, topTables: [], connections: 0, cacheHitRatio: null },
    redis: {
      usedMemoryBytes: 0,
      connectedClients: 0,
      keyspaceHits: 0,
      keyspaceMisses: 0,
      opsPerSecond: 0,
    },
    // The route passes the service's answer through — the per-job
    // breakdown (#514) is the service's to build.
    queue: { waiting: 0, active: 0, delayed: 0, jobs: [] },
    apiTraffic: {
      requestsPerMinute: 0,
      totalRequests: 0,
      errorRate: null,
      latency: { p50Ms: 0, p95Ms: 0, p99Ms: 0 },
      topEndpoints: [],
    },
    server: {
      process: { rssBytes: 0, heapUsedBytes: 0, heapTotalBytes: 0 },
      cgroup: { memoryCurrentBytes: null, memoryLimitBytes: null, cpuUsageMs: null, cpuThrottledMs: null },
    },
    storage: { filesystems: [], unavailable: [] },
  };
}

describe('GET /stats/system (#266)', () => {
  it('answers the assembled reading, valid against the response DTO', async () => {
    const result = emptyStats();
    const base = await mount(systemStatsRoutes({ service: fakeService({ result }) }));
    const res = await fetch(`${base}/stats/system`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(SYSTEM_STATS_RESPONSE_DTO.parse(body)).toEqual(body);
    expect(body).toEqual(result);
  });

  it('forwards a collector fault to the error handler', async () => {
    const base = await mount(systemStatsRoutes({ service: fakeService({ error: new Error('db down') }) }));
    const res = await fetch(`${base}/stats/system`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });

  it('reads at request time — every call reaches the service', async () => {
    const service = fakeService();
    const base = await mount(systemStatsRoutes({ service }));
    await fetch(`${base}/stats/system`);
    await fetch(`${base}/stats/system`);
    expect(service.state.calls).toBe(2);
  });
});

describe('the system mount claims /stats/system (#266)', () => {
  it('answers system stats — the fixed path wins, :module never sees the word', async () => {
    const moduleCalls: string[] = [];
    const modules = express.Router();
    modules.get('/:module', (req, res) => {
      moduleCalls.push(req.params['module'] ?? '');
      void res.json({ module: req.params['module'] ?? null });
    });
    const base = await mount(systemStatsRoutes({ service: fakeService() }), modules);

    const system = await fetch(`${base}/stats/system`);
    expect(system.status).toBe(200);
    await expect(system.json()).resolves.toMatchObject({ queue: { waiting: 0 } });

    // The module router still answers every other word — the fixed path
    // claims only "system".
    const tv = await fetch(`${base}/stats/tv`);
    expect(tv.status).toBe(200);
    expect(moduleCalls).toEqual(['tv']);
  });
});