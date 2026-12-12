import { describe, expect, it, vi } from 'vitest';
import type { TvMetadataEpisode, TvMetadataSeries } from '@mediarr/shared';
import type { TvMetadataProvider } from './types.js';
import { TvMetadataError } from './types.js';
import { runTvMetadataRefresh, toAirDate } from './refresh.js';
import type { TvEpisodeMetadataWrite, TvRefreshStore } from './refresh-store.js';

interface FakeState {
  series: Array<{ id: string; tmdbId: number | null; monitored: boolean }>;
  seasons: Array<{ id: string; seriesId: string; seasonNumber: number }>;
  episodes: Array<{
    id: string;
    seasonId: string;
    episodeNumber: string;
    title: string | null;
    airDate: Date | null;
    stillUrl: string | null;
    mediaItemId: string | null;
    filePath: string | null;
  }>;
  updates: Array<{ id: string; values: { title?: string; airDate?: Date; stillUrl?: string } }>;
}

function fakeStore(state: Partial<FakeState> = {}): TvRefreshStore & { state: FakeState } {
  const full: FakeState = { series: [], seasons: [], episodes: [], updates: [], ...state };
  let nextId = 1;
  const store: TvRefreshStore & { state: FakeState } = {
    state: full,
    listMonitoredIdentifiedSeries: vi.fn(async () =>
      full.series
        .filter((row) => row.monitored && row.tmdbId !== null)
        .map((row) => ({ id: row.id, tmdbId: row.tmdbId as number })),
    ),
    findSeason: vi.fn(async (seriesId: string, seasonNumber: number) => {
      return full.seasons.find((s) => s.seriesId === seriesId && s.seasonNumber === seasonNumber) ?? null;
    }),
    createSeason: vi.fn(async (seriesId: string, seasonNumber: number) => {
      const created = { id: `season-${nextId++}`, seriesId, seasonNumber };
      full.seasons.push(created);
      return { id: created.id };
    }),
    listEpisodes: vi.fn(async (seasonId: string) =>
      full.episodes
        .filter((row) => row.seasonId === seasonId)
        .map((row) => ({ id: row.id, episodeNumber: row.episodeNumber })),
    ),
    updateEpisodeMetadata: vi.fn(
      async (id: string, values: { title?: string; airDate?: Date; stillUrl?: string }) => {
        full.updates.push({ id, values });
      },
    ),
    insertEpisode: vi.fn(async (row: TvEpisodeMetadataWrite) => {
      full.episodes.push({
        id: `ep-${nextId++}`,
        seasonId: row.seasonId,
        episodeNumber: row.episodeNumber,
        title: row.title,
        airDate: row.airDate,
        stillUrl: row.stillUrl,
        mediaItemId: null,
        filePath: null,
      });
    }),
  };
  return store;
}

function fakeProvider(overrides: Partial<TvMetadataProvider> = {}): TvMetadataProvider {
  return {
    searchSeries: vi.fn().mockResolvedValue([]),
    getSeries: vi.fn().mockResolvedValue(null),
    getSeasonEpisodes: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function metadataSeries(overrides: Partial<TvMetadataSeries> = {}): TvMetadataSeries {
  return {
    tmdbId: 1396,
    title: 'Breaking Bad',
    overview: null,
    posterUrl: null,
    firstAiredAt: '2008-01-20',
    status: 'Returning Series',
    network: null,
    seasons: [{ seasonNumber: 1, episodeCount: 2 }],
    ...overrides,
  };
}

function metadataEpisode(overrides: Partial<TvMetadataEpisode> = {}): TvMetadataEpisode {
  return {
    seasonNumber: 1,
    episodeNumber: 1,
    title: 'Pilot',
    overview: null,
    airDate: '2008-01-20',
    stillUrl: null,
    ...overrides,
  };
}

function trackedSeries(state: FakeState, id = 'series-1', tmdbId: number | null = 1396): string {
  state.series.push({ id, tmdbId, monitored: true });
  return id;
}

describe('toAirDate', () => {
  it('parses valid YYYY-MM-DD to a UTC-midnight Date', () => {
    expect(toAirDate('2026-12-01')?.toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('returns null for null, malformed and calendar-invalid dates', () => {
    expect(toAirDate(null)).toBeNull();
    expect(toAirDate('')).toBeNull();
    expect(toAirDate('not-a-date')).toBeNull();
    expect(toAirDate('2026-12-1')).toBeNull();
    // Date would silently roll this over to March.
    expect(toAirDate('2026-02-30')).toBeNull();
  });
});

describe('runTvMetadataRefresh', () => {
  it('creates episodes the provider knows about but no file matches yet', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(metadataSeries()),
      getSeasonEpisodes: vi.fn().mockResolvedValue([
        metadataEpisode({ episodeNumber: 1, title: 'Pilot', airDate: '2008-01-20' }),
        metadataEpisode({ episodeNumber: 2, title: "Cat's in the Bag...", airDate: '2008-01-27' }),
      ]),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary).toEqual({
      seriesRefreshed: 1,
      seriesFailed: 0,
      seasonsCreated: 1,
      episodesCreated: 2,
      episodesUpdated: 0,
      episodesSkipped: 0,
    });
    expect(store.state.episodes).toEqual([
      {
        id: 'ep-2',
        seasonId: 'season-1',
        episodeNumber: '1',
        title: 'Pilot',
        airDate: new Date('2008-01-20T00:00:00.000Z'),
        stillUrl: null,
        mediaItemId: null,
        filePath: null,
      },
      {
        id: 'ep-3',
        seasonId: 'season-1',
        episodeNumber: '2',
        title: "Cat's in the Bag...",
        airDate: new Date('2008-01-27T00:00:00.000Z'),
        stillUrl: null,
        mediaItemId: null,
        filePath: null,
      },
    ]);
    expect(seriesId).toBe('series-1');
  });

  it('refreshes existing rows write-through and never erases with nulls', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state);
    store.state.seasons.push({ id: 'season-9', seriesId, seasonNumber: 1 });
    store.state.episodes.push({
      id: 'ep-keep',
      seasonId: 'season-9',
      episodeNumber: '1',
      title: 'Old Title',
      airDate: new Date('2008-01-20T00:00:00.000Z'),
      stillUrl: null,
      mediaItemId: 'mi-1',
      filePath: '/tv/bb/s01e01.mkv',
    });
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(metadataSeries()),
      // Provider knows less than we do: null title/airDate/stillUrl must not
      // touch the tracked row.
      getSeasonEpisodes: vi.fn().mockResolvedValue([
        metadataEpisode({ episodeNumber: 1, title: null, airDate: null, stillUrl: null }),
      ]),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.episodesUpdated).toBe(0);
    expect(summary.episodesCreated).toBe(0);
    expect(store.state.updates).toEqual([]);
    expect(store.state.episodes).toHaveLength(1);
  });

  it('applies corrected provider values to existing rows', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state);
    store.state.seasons.push({ id: 'season-9', seriesId, seasonNumber: 1 });
    store.state.episodes.push({
      id: 'ep-keep',
      seasonId: 'season-9',
      episodeNumber: '2',
      title: null,
      airDate: null,
      stillUrl: null,
      mediaItemId: 'mi-2',
      filePath: '/tv/bb/s01e02.mkv',
    });
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(metadataSeries()),
      getSeasonEpisodes: vi.fn().mockResolvedValue([
        metadataEpisode({
          episodeNumber: 2,
          title: "Cat's in the Bag...",
          airDate: '2008-01-27',
          stillUrl: 'https://still.invalid/2.jpg',
        }),
      ]),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.episodesUpdated).toBe(1);
    expect(store.state.updates).toEqual([
      {
        id: 'ep-keep',
        values: {
          title: "Cat's in the Bag...",
          airDate: new Date('2008-01-27T00:00:00.000Z'),
          stillUrl: 'https://still.invalid/2.jpg',
        },
      },
    ]);
  });

  it('skips provider episodes covered by a multi-episode range row', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state);
    store.state.seasons.push({ id: 'season-9', seriesId, seasonNumber: 1 });
    store.state.episodes.push({
      id: 'ep-range',
      seasonId: 'season-9',
      episodeNumber: '5-6',
      title: 'Double Feature',
      airDate: null,
      stillUrl: null,
      mediaItemId: 'mi-5',
      filePath: '/tv/bb/s01e05e06.mkv',
    });
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({ seasons: [{ seasonNumber: 1, episodeCount: 3 }] }),
      ),
      getSeasonEpisodes: vi.fn().mockResolvedValue([
        metadataEpisode({ episodeNumber: 5 }),
        metadataEpisode({ episodeNumber: 6 }),
        metadataEpisode({ episodeNumber: 7, title: 'Seven' }),
      ]),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.episodesSkipped).toBe(2);
    expect(summary.episodesCreated).toBe(1);
    expect(store.state.episodes.map((row) => row.episodeNumber)).toEqual(['5-6', '7']);
  });

  it('counts a series the provider no longer knows as a failure', async () => {
    const store = fakeStore();
    store.state.series.push(
      { id: 'series-gone', tmdbId: 111, monitored: true },
      { id: 'series-ok', tmdbId: 222, monitored: true },
    );
    const provider = fakeProvider({
      getSeries: vi.fn(async (tmdbId: number) =>
        tmdbId === 111 ? null : metadataSeries({ tmdbId: 222, seasons: [] }),
      ),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary).toMatchObject({ seriesRefreshed: 1, seriesFailed: 1 });
  });

  it('isolates one series failure and keeps refreshing the rest', async () => {
    const store = fakeStore();
    store.state.series.push(
      { id: 'series-a', tmdbId: 111, monitored: true },
      { id: 'series-b', tmdbId: 222, monitored: true },
    );
    const provider = fakeProvider({
      getSeries: vi.fn(async (tmdbId: number) => {
        if (tmdbId === 111) throw new TvMetadataError('timeout');
        return metadataSeries({ tmdbId: 222, seasons: [] });
      }),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary).toMatchObject({ seriesRefreshed: 1, seriesFailed: 1 });
  });

  it('lets non-provider errors fail the job loudly', async () => {
    const store = fakeStore();
    trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockRejectedValue(new Error('bug in the store')),
    });

    await expect(runTvMetadataRefresh(store, provider)).rejects.toThrow('bug in the store');
  });

  it('never refreshes unmonitored or unmatched series', async () => {
    const store = fakeStore();
    store.state.series.push(
      { id: 'series-unmonitored', tmdbId: 333, monitored: false },
      { id: 'series-unmatched', tmdbId: null, monitored: true },
    );
    const provider = fakeProvider();

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary).toEqual({
      seriesRefreshed: 0,
      seriesFailed: 0,
      seasonsCreated: 0,
      episodesCreated: 0,
      episodesUpdated: 0,
      episodesSkipped: 0,
    });
    expect(provider.getSeries).not.toHaveBeenCalled();
  });

  it('is idempotent: a second run updates instead of duplicating', async () => {
    const store = fakeStore();
    trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(metadataSeries()),
      getSeasonEpisodes: vi.fn().mockResolvedValue([metadataEpisode({ episodeNumber: 1 })]),
    });

    const first = await runTvMetadataRefresh(store, provider);
    const second = await runTvMetadataRefresh(store, provider);

    expect(first.episodesCreated).toBe(1);
    expect(second.episodesCreated).toBe(0);
    expect(second.episodesUpdated).toBe(1);
    expect(store.state.episodes).toHaveLength(1);
  });
});