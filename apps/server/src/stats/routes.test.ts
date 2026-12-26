import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import type { StatsOverviewResponseDto, StatsTvModuleDto } from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import { statsRoutes } from './routes.js';
import { StatsError, type StatsService } from './service.js';

/**
 * The statistics routes' wire contract against a fake service — the same
 * mount shape app.ts uses (minus the auth chain, which the middleware
 * tests own): the router answers GET /overview and GET /stats/:module
 * (#262), forwards faults, hands the service the caller's role — the
 * libraries section is admin-only information (#628 review) — and answers
 * the service's 404 with the registry's not_found envelope.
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
  moduleCalls: string[];
}

function fakeService(
  overrides: {
    overviewError?: Error;
    result?: StatsOverviewResponseDto;
    moduleError?: Error;
    moduleResult?: StatsTvModuleDto;
  } = {},
): FakeStatsService {
  const isAdminCalls: boolean[] = [];
  const moduleCalls: string[] = [];
  return {
    isAdminCalls,
    moduleCalls,
    async overview(isAdmin: boolean) {
      isAdminCalls.push(isAdmin);
      if (overrides.overviewError) {
        throw overrides.overviewError;
      }
      return (overrides.result ?? emptyOverview()) as StatsOverviewResponseDto;
    },
    async moduleStats(moduleId: string) {
      moduleCalls.push(moduleId);
      if (overrides.moduleError) {
        throw overrides.moduleError;
      }
      return overrides.moduleResult ?? emptyTvModule();
    },
  };
}

function emptyOverview(): StatsOverviewResponseDto {
  return { modules: [], totals: { grabbed: 0, imported: 0, downloading: 0, failed: 0, grabbedBytes: 0, grabbedUnknownSize: 0, imports: { succeeded: 0, failed: 0, filesImported: 0, filesSkipped: 0 } }, libraries: [] };
}

function emptyTvModule(): StatsTvModuleDto {
  return {
    moduleId: 'tv',
    unit: 'episodes',
    have: 0,
    missing: 0,
    percent: null,
    monitored: 0,
    titles: 0,
    unmatched: 0,
    addedPerMonth: [],
    decades: [],
    titlesWithoutYear: 0,
    quality: [],
    pipeline: { grabbed: 0, imported: 0, downloading: 0, failed: 0, grabbedBytes: 0, grabbedUnknownSize: 0, imports: { succeeded: 0, failed: 0, filesImported: 0, filesSkipped: 0 } },
    series: 0,
    seasons: 0,
    episodes: 0,
    episodesAiringInNext7Days: 0,
    perSeriesCompletion: [],
  };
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

describe('GET /stats/:module (#262)', () => {
  it('answers the module the service assembled and passes the id through', async () => {
    const service = fakeService();
    const base = await mount(service);
    const res = await fetch(`${base}/stats/tv`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(emptyTvModule());
    expect(service.moduleCalls).toEqual(['tv']);
  });

  it('keeps /overview ahead of the parameterized mount', async () => {
    const service = fakeService();
    const base = await mount(service);
    const res = await fetch(`${base}/stats/overview`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(emptyOverview());
    // The fixed path wins: :module never sees the word "overview".
    expect(service.moduleCalls).toEqual([]);
  });

  it('answers the registry 404 for an unknown module id', async () => {
    const base = await mount(fakeService({ moduleError: new StatsError(404, 'not_found') }));
    const res = await fetch(`${base}/stats/games`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('forwards a service fault to the error handler', async () => {
    const base = await mount(fakeService({ moduleError: new Error('db down') }));
    const res = await fetch(`${base}/stats/tv`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });
});