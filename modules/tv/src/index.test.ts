import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '@mediarr/module-api';
import type { TvMetadataProvider } from './metadata/types.js';
import { TvMetadataError } from './metadata/types.js';
import type { TvCalendarEpisodeRow, TvCalendarStore } from './calendar/store.js';
import { createTvModule } from './index.js';

// The metadata routes don't touch the module context; a stub satisfies the
// MediarrModule contract for mounting.
const stubCtx = {
  db: undefined as never,
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  enqueueJob: async () => '',
} as ModuleContext;

function fakeProvider(overrides: Partial<TvMetadataProvider> = {}): TvMetadataProvider {
  return {
    searchSeries: vi.fn().mockResolvedValue([]),
    getSeries: vi.fn().mockResolvedValue(null),
    getSeasonEpisodes: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

let baseUrl: string;
const servers: Server[] = [];

async function mount(router: Router): Promise<string> {
  const app = express();
  // The server mounts the module router as-is (under /api/v1/modules/tv),
  // so routes keep their own /metadata prefix here too.
  app.use(router);
  // Mirrors apps/server/src/app.ts: unhandled errors become a static 500.
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

beforeAll(async () => {
  baseUrl = await mount(createTvModule().createRouter(stubCtx));
});

afterAll(async () => {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe('TV metadata routes', () => {
  it('answers 503 provider_not_configured without an API key', async () => {
    const res = await fetch(`${baseUrl}/metadata/search?q=anything`);
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: 'provider_not_configured' });
  });

  it('keeps the /library stub working without a provider', async () => {
    const res = await fetch(`${baseUrl}/library`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ module: 'tv', status: 'not-implemented' });
  });
});

describe('TV metadata routes with a provider', () => {
  it('passes a validated query to searchSeries and returns its hits', async () => {
    const provider = fakeProvider({
      searchSeries: vi.fn().mockResolvedValue([
        {
          tmdbId: 1399,
          title: 'Game of Thrones',
          overview: null,
          posterUrl: null,
          firstAiredAt: '2011-04-17',
        },
      ]),
    });
    const url = await mount(createTvModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/search?q=%20game%20of%20thrones%20`);
    expect(res.status).toBe(200);
    expect(provider.searchSeries).toHaveBeenCalledWith('game of thrones');
  });

  it('rejects missing, empty and oversized queries with 400 invalid_query', async () => {
    const provider = fakeProvider();
    const url = await mount(createTvModule({ metadataProvider: provider }).createRouter(stubCtx));

    for (const q of ['', '   ', `x`.repeat(101)]) {
      const suffix = q === '' ? '' : `?q=${encodeURIComponent(q)}`;
      const res = await fetch(`${url}/metadata/search${suffix}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_query' });
    }
    expect(provider.searchSeries).not.toHaveBeenCalled();
  });

  it('maps a missing series to 404 not_found', async () => {
    const provider = fakeProvider({ getSeries: vi.fn().mockResolvedValue(null) });
    const url = await mount(createTvModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/series/4245`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects non-numeric and oversized series ids with 400', async () => {
    const provider = fakeProvider();
    const url = await mount(createTvModule({ metadataProvider: provider }).createRouter(stubCtx));

    for (const id of ['abc', '-1', '0', '2147483648']) {
      const res = await fetch(`${url}/metadata/series/${id}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_series_id' });
    }
    expect(provider.getSeries).not.toHaveBeenCalled();
  });

  it('passes id and season through to getSeasonEpisodes', async () => {
    const provider = fakeProvider({
      getSeasonEpisodes: vi.fn().mockResolvedValue([
        {
          seasonNumber: 1,
          episodeNumber: 1,
          title: 'Winter Is Coming',
          overview: null,
          airDate: '2011-04-17',
          stillUrl: null,
        },
      ]),
    });
    const url = await mount(createTvModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/series/1399/episodes?season=1`);
    expect(res.status).toBe(200);
    expect(provider.getSeasonEpisodes).toHaveBeenCalledWith(1399, 1);
  });

  it('rejects a missing or invalid season with 400 invalid_season', async () => {
    const provider = fakeProvider();
    const url = await mount(createTvModule({ metadataProvider: provider }).createRouter(stubCtx));

    for (const query of ['', '?season=abc', '?season=-1', '?season=101']) {
      const res = await fetch(`${url}/metadata/series/1399/episodes${query}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_season' });
    }
    expect(provider.getSeasonEpisodes).not.toHaveBeenCalled();
  });

  it('maps provider reason codes to their HTTP statuses', async () => {
    const cases: Array<[TvMetadataError, number]> = [
      [new TvMetadataError('rate_limited'), 429],
      [new TvMetadataError('unauthorized'), 502],
      [new TvMetadataError('timeout'), 502],
      [new TvMetadataError('invalid_response'), 502],
    ];
    for (const [error, status] of cases) {
      const provider = fakeProvider({ searchSeries: vi.fn().mockRejectedValue(error) });
      const url = await mount(createTvModule({ metadataProvider: provider }).createRouter(stubCtx));

      const res = await fetch(`${url}/metadata/search?q=x`);
      expect(res.status).toBe(status);
      await expect(res.json()).resolves.toEqual({ error: error.reason });
    }
  });

  it('lets unknown errors fall through to the server error handler', async () => {
    const provider = fakeProvider({ searchSeries: vi.fn().mockRejectedValue(new Error('boom')) });
    const url = await mount(createTvModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/search?q=x`);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'internal_error' });
  });
});

function fakeCalendarStore(overrides: Partial<TvCalendarStore> = {}): TvCalendarStore {
  return {
    listEpisodesInWindow: vi.fn().mockResolvedValue([]),
    listMissingEpisodes: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function episodeRow(overrides: Partial<TvCalendarEpisodeRow> = {}): TvCalendarEpisodeRow {
  return {
    episodeId: 'ep-1',
    seriesId: 'series-1',
    seriesTitle: 'Breaking Bad',
    seasonNumber: 1,
    episodeNumber: '1',
    title: 'Pilot',
    airDate: new Date('2026-12-01T03:00:00.000Z'),
    stillUrl: null,
    monitored: true,
    mediaItemId: null,
    filePath: null,
    quality: null,
    ...overrides,
  };
}

describe('TV calendar routes (issue #102)', () => {
  it('rejects invalid, reversed and oversized windows with their error codes', async () => {
    const store = fakeCalendarStore();
    const url = await mount(createTvModule({ calendarStore: store }).createRouter(stubCtx));

    const cases: Array<[string, string]> = [
      ['', 'invalid_window'],
      ['?start=2026-12-01', 'invalid_window'],
      ['?end=2026-12-01', 'invalid_window'],
      ['?start=nonsense&end=2026-12-01', 'invalid_window'],
      ['?start=2026-12-08&end=2026-12-01', 'window_order'],
      ['?start=2020-01-01&end=2026-12-01', 'window_too_large'],
    ];
    for (const [query, error] of cases) {
      const res = await fetch(`${url}/calendar${query}`);
      expect(res.status, query).toBe(400);
      await expect(res.json(), query).resolves.toEqual({ error });
    }
    expect(store.listEpisodesInWindow).not.toHaveBeenCalled();
  });

  it('passes the normalized window to the store and returns DTO-shaped episodes', async () => {
    const store = fakeCalendarStore({
      listEpisodesInWindow: vi.fn().mockResolvedValue([
        episodeRow(),
        episodeRow({
          episodeId: 'ep-2',
          episodeNumber: '2',
          title: 'The Cat in the Bag…',
          mediaItemId: 'mi-2',
          // A graded quality (issue #110) rides along for the UI badges
          // (#112); the route must serialize it, not drop it.
          quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
        }),
      ]),
    });
    const url = await mount(createTvModule({ calendarStore: store }).createRouter(stubCtx));

    const res = await fetch(`${url}/calendar?start=2026-12-01&end=2026-12-07`);
    expect(res.status).toBe(200);
    expect(store.listEpisodesInWindow).toHaveBeenCalledWith(
      new Date('2026-12-01T00:00:00.000Z'),
      new Date('2026-12-07T23:59:59.999Z'),
    );
    await expect(res.json()).resolves.toEqual({
      start: '2026-12-01T00:00:00.000Z',
      end: '2026-12-07T23:59:59.999Z',
      episodes: [
        {
          episodeId: 'ep-1',
          seriesId: 'series-1',
          seriesTitle: 'Breaking Bad',
          seasonNumber: 1,
          episodeNumber: '1',
          title: 'Pilot',
          airDate: '2026-12-01T03:00:00.000Z',
          stillUrl: null,
          monitored: true,
          hasFile: false,
          quality: null,
        },
        {
          episodeId: 'ep-2',
          seriesId: 'series-1',
          seriesTitle: 'Breaking Bad',
          seasonNumber: 1,
          episodeNumber: '2',
          title: 'The Cat in the Bag…',
          airDate: '2026-12-01T03:00:00.000Z',
          stillUrl: null,
          monitored: true,
          hasFile: true,
          quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
        },
      ],
    });
  });

  it('answers /missing with the episodes the store reports', async () => {
    const store = fakeCalendarStore({
      listMissingEpisodes: vi.fn().mockResolvedValue([
        episodeRow({ episodeId: 'ep-9', episodeNumber: '9', filePath: null }),
      ]),
    });
    const url = await mount(createTvModule({ calendarStore: store }).createRouter(stubCtx));

    const res = await fetch(`${url}/missing`);
    expect(res.status).toBe(200);
    expect(store.listMissingEpisodes).toHaveBeenCalledTimes(1);
    const [now] = (store.listMissingEpisodes as ReturnType<typeof vi.fn>).mock.calls[0] as [Date];
    expect(now).toBeInstanceOf(Date);
    await expect(res.json()).resolves.toEqual({
      episodes: [
        {
          episodeId: 'ep-9',
          seriesId: 'series-1',
          seriesTitle: 'Breaking Bad',
          seasonNumber: 1,
          episodeNumber: '9',
          title: 'Pilot',
          airDate: '2026-12-01T03:00:00.000Z',
          stillUrl: null,
          monitored: true,
          hasFile: false,
          quality: null,
        },
      ],
    });
  });
});