import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import type {
  StatsHistoryResponseDto,
  StatsOverviewResponseDto,
  StatsTvModuleDto,
} from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import { statsRoutes } from './routes.js';
import { StatsError, type StatsService } from './service.js';

/**
 * The statistics routes' wire contract against a fake service — the same
 * mount shape app.ts uses (minus the auth chain, which the middleware
 * tests own): the router answers GET /overview, GET /stats/history (#263)
 * and GET /stats/:module (#262), forwards faults, hands the service the
 * caller's role — the libraries section is admin-only information (#628
 * review) — and answers the service's 404 with the registry's not_found
 * envelope.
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
  historyCalls: Array<{ module?: string; days?: number }>;
}

function fakeService(
  overrides: {
    overviewError?: Error;
    result?: StatsOverviewResponseDto;
    moduleError?: Error;
    moduleResult?: StatsTvModuleDto;
    historyError?: Error;
    historyResult?: StatsHistoryResponseDto;
  } = {},
): FakeStatsService {
  const isAdminCalls: boolean[] = [];
  const moduleCalls: string[] = [];
  const historyCalls: Array<{ module?: string; days?: number }> = [];
  return {
    isAdminCalls,
    moduleCalls,
    historyCalls,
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
    async history(query) {
      historyCalls.push(query);
      if (overrides.historyError) {
        throw overrides.historyError;
      }
      return overrides.historyResult ?? { firstDay: null, rows: [] };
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

describe('GET /stats/history (#263)', () => {
  it('answers the history the service assembled and passes the query through', async () => {
    const result: StatsHistoryResponseDto = {
      firstDay: '2026-12-20',
      rows: [
        {
          moduleId: 'tv',
          day: '2026-12-24',
          titles: 10,
          total: 32,
          have: 27,
          missing: 5,
          monitored: 32,
          playtimeMs: 0,
          grabbedBytes: 1500,
          grabbedUnknownSize: 2,
          titlesAdded: 3,
        },
      ],
    };
    const service = fakeService({ historyResult: result });
    const base = await mount(service);
    const res = await fetch(`${base}/stats/history?module=tv&days=14`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(service.historyCalls).toEqual([{ module: 'tv', days: 14 }]);
  });

  it('keeps /history ahead of the parameterized mount', async () => {
    const service = fakeService();
    const base = await mount(service);
    const res = await fetch(`${base}/stats/history`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ firstDay: null, rows: [] });
    // The fixed path wins: :module never sees the word "history".
    expect(service.moduleCalls).toEqual([]);
    expect(service.historyCalls).toEqual([{}]);
  });

  it('answers 400 for a malformed look-back', async () => {
    const base = await mount(fakeService());
    for (const query of ['days=abc', 'days=0', 'days=-1', 'days=1.5']) {
      const res = await fetch(`${base}/stats/history?${query}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_request' });
    }
  });

  it('answers 400 — never a 500 — for a look-back past the Date range (#263 review)', async () => {
    // days=1000000000 pushed the service's date arithmetic past the Date
    // range: Invalid Time Value out of historySinceDay, a 500 for any
    // signed-in user. The schema's cap answers the overflow 400 instead,
    // and the cap itself stays a legitimate decade of look-back.
    const service = fakeService();
    const base = await mount(service);
    for (const query of ['days=1000000000', 'days=3661', 'days=99999999']) {
      const res = await fetch(`${base}/stats/history?${query}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_request' });
      expect(service.historyCalls).toHaveLength(0);
    }
    // The boundary itself is accepted and reaches the service.
    const accepted = await fetch(`${base}/stats/history?days=3660`);
    expect(accepted.status).toBe(200);
    expect(service.historyCalls).toEqual([{ days: 3660 }]);
  });

  it('answers the registry 404 for an unknown module', async () => {
    const base = await mount(fakeService({ historyError: new StatsError(404, 'not_found') }));
    const res = await fetch(`${base}/stats/history?module=games`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('forwards a service fault to the error handler', async () => {
    const base = await mount(fakeService({ historyError: new Error('db down') }));
    const res = await fetch(`${base}/stats/history`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });
});