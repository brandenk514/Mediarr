import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import type { StatsOverviewResponseDto } from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import { statsRoutes } from './routes.js';
import type { StatsService } from './service.js';

/**
 * The overview route's wire contract against a fake service — the same
 * mount shape app.ts uses (minus the auth chain, which the middleware
 * tests own): the router answers GET /overview, forwards faults, and hands
 * the service the caller's role — the libraries section is admin-only
 * information (#628 review).
 */

const servers: Server[] = [];

async function mount(service: StatsService, session?: SessionData): Promise<string> {
  const app = express();
  app.use(express.json());
  if (session !== undefined) {
    app.use((req: Request, _res: Response, next: NextFunction) => {
      req.session = session;
      next();
    });
  }
  const router: Router = statsRoutes({ service });
  app.use('/stats', router);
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

interface FakeStatsService extends StatsService {
  isAdminCalls: boolean[];
}

function fakeService(
  overrides: {
    overviewError?: Error;
    result?: StatsOverviewResponseDto;
  } = {},
): FakeStatsService {
  const isAdminCalls: boolean[] = [];
  return {
    isAdminCalls,
    async overview(isAdmin: boolean) {
      isAdminCalls.push(isAdmin);
      if (overrides.overviewError) {
        throw overrides.overviewError;
      }
      return (overrides.result ?? emptyOverview()) as StatsOverviewResponseDto;
    },
  };
}

function emptyOverview(): StatsOverviewResponseDto {
  return { modules: [], totals: { grabbed: 0, imported: 0, downloading: 0, failed: 0, grabbedBytes: 0, grabbedUnknownSize: 0, imports: { succeeded: 0, failed: 0, filesImported: 0, filesSkipped: 0 } }, libraries: [] };
}

describe('GET /stats/overview (#261)', () => {
  it('answers the overview the service assembled', async () => {
    const base = await mount(fakeService());
    const res = await fetch(`${base}/stats/overview`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(emptyOverview());
  });

  it('forwards a service fault to the error handler', async () => {
    const base = await mount(fakeService({ overviewError: new Error('db down') }));
    const res = await fetch(`${base}/stats/overview`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });

  it('hands the service the caller role — the libraries section is admin-only (#628 review)', async () => {
    const service = fakeService();
    // No session installed: requireAuth owns that chain, and without one
    // the route answers as a non-admin.
    const plain = await mount(service);
    await fetch(`${plain}/stats/overview`);
    expect(service.isAdminCalls).toEqual([false]);
    const adminBase = await mount(service, {
      userId: 'u1',
      username: 'admin',
      role: 'admin',
      epoch: '0',
      createdAt: '2026-12-26T00:00:00.000Z',
    });
    await fetch(`${adminBase}/stats/overview`);
    expect(service.isAdminCalls).toEqual([false, true]);
  });
});