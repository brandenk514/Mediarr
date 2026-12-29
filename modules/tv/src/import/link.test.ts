import { describe, expect, it, vi } from 'vitest';
import { linkImportedEpisodeFile } from './link.js';
import type {
  TvEpisodeFileLinkWrite,
  TvImportStore,
  TvSeriesRow,
} from './store.js';

/**
 * The import-time episode link (#639): the engine's series match minus the
 * create, one row per episode number a file holds (#285). The fakes fail
 * loudly on the methods the link must never call — a created series is the
 * bug these tests exist to prevent.
 */

interface FakeState {
  /** Seeded as the store would answer listSeriesByTitle; title drives the match. */
  series: Array<{ id: string; title?: string }>;
  seasons: Array<{ id: string; seriesId: string; seasonNumber: number }>;
  links: TvEpisodeFileLinkWrite[];
}

function never(): never {
  throw new Error('the link step must never call this');
}

function fakeStore(state: Partial<FakeState> = {}): TvImportStore & { state: FakeState } {
  const full: FakeState = { series: [], seasons: [], links: [], ...state };
  let nextSeason = 1;
  const store: TvImportStore & { state: FakeState } = {
    state: full,
    listEpisodeItems: vi.fn(() => never()),
    listSeriesItems: vi.fn(() => never()),
    listSeriesRows: vi.fn(() => never()),
    findSeriesByTmdbId: vi.fn(() => never()),
    findSeriesByTitle: vi.fn(async (title: string) => {
      // Mirrors the real store: first-wins, limit 1.
      const match = full.series.find((row) => row.title === title);
      return match === undefined ? null : ({ id: match.id } satisfies TvSeriesRow);
    }),
    listSeriesByTitle: vi.fn(async (title: string) =>
      // Mirrors the real store: every row with the exact title.
      full.series
        .filter((row) => row.title === title)
        .map((row): TvSeriesRow => ({ id: row.id })),
    ),
    findSeriesByFiles: vi.fn(() => never()),
    createSeries: vi.fn(() => never()),
    repairSeriesTmdbId: vi.fn(() => never()),
    findSeason: vi.fn(async (seriesId: string, seasonNumber: number) => {
      const match = full.seasons.find(
        (season) => season.seriesId === seriesId && season.seasonNumber === seasonNumber,
      );
      return match === undefined ? null : { id: match.id };
    }),
    createSeason: vi.fn(async (seriesId: string, seasonNumber: number) => {
      const created = { id: `season-${nextSeason++}`, seriesId, seasonNumber };
      full.seasons.push(created);
      return { id: created.id };
    }),
    upsertEpisode: vi.fn(() => never()),
    linkEpisodeFile: vi.fn(async (row: TvEpisodeFileLinkWrite) => {
      full.links.push(row);
      return true;
    }),
    listEpisodeLinks: vi.fn(() => never()),
    clearEpisodeFiles: vi.fn(() => never()),
    moveEpisodeFile: vi.fn(() => never()),
  };
  return store;
}

function linkInput(overrides: Partial<Parameters<typeof linkImportedEpisodeFile>[1]> = {}) {
  return {
    libraryFileId: 'lf-1',
    filePath: '/library/Show/Season 01/Show - S01E02.mkv',
    releasePath: '/dl/Show.S01E02.1080p.WEB-DL.mkv',
    seriesTitle: 'Show',
    seasonNumber: 1,
    episodes: [2],
    seriesId: null as string | null,
    ...overrides,
  };
}

describe('linkImportedEpisodeFile — identity', () => {
  it('links the series the grab recorded without a title lookup', async () => {
    const store = fakeStore({
      series: [{ id: 'series-9' }],
      seasons: [{ id: 'season-1', seriesId: 'series-9', seasonNumber: 1 }],
    });

    const linked = await linkImportedEpisodeFile(store, linkInput({ seriesId: 'series-9' }));

    expect(linked).toBe(true);
    expect(store.listSeriesByTitle).not.toHaveBeenCalled();
    expect(store.state.links).toHaveLength(1);
    expect(store.state.links[0]).toMatchObject({
      seasonId: 'season-1',
      episodeNumber: '2',
      libraryFileId: 'lf-1',
      filePath: '/library/Show/Season 01/Show - S01E02.mkv',
    });
  });

  it('matches the tracked series by title and creates the missing season', async () => {
    const store = fakeStore({ series: [{ id: 'series-1', title: 'Show' }] });

    const linked = await linkImportedEpisodeFile(store, linkInput());

    expect(linked).toBe(true);
    expect(store.listSeriesByTitle).toHaveBeenCalledWith('Show');
    expect(store.createSeason).toHaveBeenCalledWith('series-1', 1);
    expect(store.state.links[0]).toMatchObject({ seasonId: 'season-1', episodeNumber: '2' });
  });

  it('stays unmatched when no tracked series carries the title', async () => {
    const store = fakeStore();

    const linked = await linkImportedEpisodeFile(store, linkInput());

    expect(linked).toBe(false);
    expect(store.listSeriesByTitle).toHaveBeenCalledWith('Show');
    expect(store.createSeason).not.toHaveBeenCalled();
    expect(store.state.links).toEqual([]);
  });

  // #639 review: a first-wins guess marked a file identified while the
  // series behind its title was uncertain — movies and albums already
  // leave those unidentified.
  it('stays unidentified when two tracked series share the title', async () => {
    const store = fakeStore({
      series: [
        { id: 'series-1', title: 'Show' },
        { id: 'series-2', title: 'Show' },
      ],
      seasons: [{ id: 'season-1', seriesId: 'series-1', seasonNumber: 1 }],
    });

    const linked = await linkImportedEpisodeFile(store, linkInput());

    expect(linked).toBe(false);
    expect(store.listSeriesByTitle).toHaveBeenCalledWith('Show');
    expect(store.createSeason).not.toHaveBeenCalled();
    expect(store.state.links).toEqual([]);
  });

  it('links an ambiguous title when the grab recorded the series', async () => {
    const store = fakeStore({
      series: [
        { id: 'series-1', title: 'Show' },
        { id: 'series-2', title: 'Show' },
      ],
      seasons: [{ id: 'season-2', seriesId: 'series-2', seasonNumber: 1 }],
    });

    const linked = await linkImportedEpisodeFile(store, linkInput({ seriesId: 'series-2' }));

    expect(linked).toBe(true);
    expect(store.listSeriesByTitle).not.toHaveBeenCalled();
    expect(store.state.links).toHaveLength(1);
    expect(store.state.links[0]).toMatchObject({ seasonId: 'season-2' });
  });
});

describe('linkImportedEpisodeFile — files', () => {
  it('links every episode number a multi-episode file holds', async () => {
    const store = fakeStore({
      series: [{ id: 'series-1', title: 'Show' } as TvSeriesRow],
      seasons: [{ id: 'season-1', seriesId: 'series-1', seasonNumber: 1 }],
    });

    const linked = await linkImportedEpisodeFile(
      store,
      linkInput({ episodes: [5, 6], filePath: '/library/Show/Season 01/Show - S01E05E06.mkv' }),
    );

    expect(linked).toBe(true);
    expect(store.state.links).toHaveLength(2);
    expect(store.state.links.map((row) => row.episodeNumber)).toEqual(['5', '6']);
    // One file, one library_files row: every episode points at the same.
    expect(store.state.links.every((row) => row.libraryFileId === 'lf-1')).toBe(true);
  });

  it('grades the quality from the release name', async () => {
    const store = fakeStore({
      series: [{ id: 'series-1', title: 'Show' } as TvSeriesRow],
      seasons: [{ id: 'season-1', seriesId: 'series-1', seasonNumber: 1 }],
    });

    const linked = await linkImportedEpisodeFile(store, linkInput());

    expect(linked).toBe(true);
    expect(store.state.links[0]).toMatchObject({
      quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
    });
    expect(store.state.links[0]?.addedAt).toBeInstanceOf(Date);
  });

  it('goes by the grabbed release when the file does not say its quality (#595)', async () => {
    const store = fakeStore({
      series: [{ id: 'series-1', title: 'Show' } as TvSeriesRow],
      seasons: [{ id: 'season-1', seriesId: 'series-1', seasonNumber: 1 }],
    });
    const releaseTitle = 'Show.S01E02.720p.WEB-DL.x264-GRP';
    await linkImportedEpisodeFile(store, linkInput({ releasePath: '/dl/a.mkv', releaseTitle }));
    expect(store.state.links[0]).toMatchObject({ quality: { resolution: '720p' } });
  });

  it('grades nothing from a release name without the tokens', async () => {
    const store = fakeStore({
      series: [{ id: 'series-1', title: 'Show' } as TvSeriesRow],
      seasons: [{ id: 'season-1', seriesId: 'series-1', seasonNumber: 1 }],
    });

    await linkImportedEpisodeFile(store, linkInput({ releasePath: '/dl/Show.S01E02.mkv' }));

    expect(store.state.links[0]).toMatchObject({ quality: null });
  });
});