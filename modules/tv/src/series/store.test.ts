import { describe, expect, it } from 'vitest';
import {
  aggregateEpisodeStatsBySeries,
  compareEpisodeNumbers,
  groupSeasons,
  pickBestQuality,
  pickNewestSeason,
  summarizeSeasons,
  toDetailEpisodeDto,
  toSeasonDto,
  toSeriesDetailDto,
  toSeriesListItemDto,
  type TvSeriesDetailEpisodeRow,
  type TvSeriesEpisodeStatRow,
  type TvSeriesLibraryEntry,
  type TvSeriesLibraryRow,
} from './store.js';

const NOW = new Date('2026-12-12T00:00:00.000Z');

function statRow(overrides: Partial<TvSeriesEpisodeStatRow> = {}): TvSeriesEpisodeStatRow {
  return {
    seriesId: 'series-1',
    airDate: null,
    mediaItemId: null,
    filePath: null,
    libraryFileGone: false,
    quality: null,
    missing: false,
    ...overrides,
  };
}

function seriesRow(overrides: Partial<TvSeriesLibraryRow> = {}): TvSeriesLibraryRow {
  return {
    id: 'series-1',
    title: 'Inside Job',
    tmdbId: 97727,
    monitored: true,
    qualityProfileId: null,
    qualityProfileName: null,
    overview: 'A conspiracy-theory action comedy.',
    posterUrl: null,
    backdropPath: null,
    // The episode-resolved media-server fallback (#586 review); tests that
    // exercise it override both.
    mediaItemId: null,
    mediaItemBackdropKey: null,
    coverVersion: null,
    backdropVersion: null,
    status: 'Returning Series',
    network: 'Netflix',
    firstAiredAt: null,
    path: null,
    ...overrides,
  };
}

function entry(overrides: Partial<TvSeriesLibraryEntry> = {}): TvSeriesLibraryEntry {
  return {
    ...seriesRow(),
    stats: { total: 0, aired: 0, withFile: 0, missing: 0 },
    bestQuality: null,
    ...overrides,
  };
}

function detailEpisodeRow(
  overrides: Partial<TvSeriesDetailEpisodeRow> = {},
): TvSeriesDetailEpisodeRow {
  return {
    episodeId: 'ep-1',
    seasonNumber: 1,
    episodeNumber: '1',
    title: ' Pilot ',
    airDate: new Date('2021-10-22T00:00:00.000Z'),
    stillUrl: null,
    mediaItemId: null,
    filePath: null,
    libraryFileGone: false,
    quality: null,
    ...overrides,
  };
}

describe('aggregateEpisodeStatsBySeries', () => {
  it('counts total, aired and withFile per series with the missing view predicates', () => {
    const stats = aggregateEpisodeStatsBySeries(
      [
        // Aired with a file path.
        statRow({ airDate: new Date('2026-12-01T00:00:00.000Z'), filePath: '/tv/a.mkv' }),
        // Aired, no file.
        statRow({ airDate: new Date('2026-12-02T00:00:00.000Z'), missing: true }),
        // Unaired (future) with a file — counts toward total/withFile only.
        statRow({ airDate: new Date('2027-01-01T00:00:00.000Z'), filePath: '/tv/b.mkv' }),
        // No air date, matched to a media item — total/withFile only.
        statRow({ mediaItemId: 'mi-1' }),
        // A second series, whose episode aired but isn't looked for, keeps its own counts.
        statRow({ seriesId: 'series-2', airDate: new Date('2026-11-01T00:00:00.000Z') }),
      ],
      NOW,
    );

    expect(stats.get('series-1')).toEqual({ total: 4, aired: 2, withFile: 3, missing: 1 });
    expect(stats.get('series-2')).toEqual({ total: 1, aired: 1, withFile: 0, missing: 0 });
  });

  it('treats an air date exactly at `now` as unaired (strictly-before predicate)', () => {
    const stats = aggregateEpisodeStatsBySeries(
      [statRow({ airDate: new Date(NOW) }), statRow({ airDate: new Date(NOW.getTime() - 1) })],
      NOW,
    );
    expect(stats.get('series-1')).toEqual({ total: 2, aired: 1, withFile: 0, missing: 0 });
  });

  it('returns an empty map for no rows', () => {
    expect(aggregateEpisodeStatsBySeries([], NOW).size).toBe(0);
  });
});

describe('pickBestQuality (issue #124)', () => {
  const graded = (resolution: string, source: string) => ({
    resolution,
    source,
    gradedFrom: 'filename',
  });

  it('picks the best catalog rank among file-bearing graded episodes', () => {
    expect(
      pickBestQuality([
        { quality: graded('720p', 'web'), hasFile: true },
        { quality: graded('1080p', 'web'), hasFile: true },
        { quality: graded('720p', 'bluray'), hasFile: true },
      ]),
    ).toEqual(graded('1080p', 'web'));
    // Catalog order is resolution-major (#109): 2160p/bluray outranks all.
    expect(
      pickBestQuality([
        { quality: graded('1080p', 'web'), hasFile: true },
        { quality: graded('2160p', 'bluray'), hasFile: true },
      ]),
    ).toEqual(graded('2160p', 'bluray'));
  });

  it('ignores file-less episodes even when they grade higher', () => {
    expect(
      pickBestQuality([
        { quality: graded('1080p', 'web'), hasFile: true },
        { quality: graded('2160p', 'bluray'), hasFile: false },
      ]),
    ).toEqual(graded('1080p', 'web'));
  });

  it('ignores malformed and legacy slots (parse-never-guess)', () => {
    expect(
      pickBestQuality([
        { quality: { oops: true }, hasFile: true },
        { quality: { resolution: '4K', source: 'web', gradedFrom: 'filename' }, hasFile: true },
        { quality: { resolution: '1080p', source: 'web' }, hasFile: true },
        { quality: graded('720p', 'hdtv'), hasFile: true },
      ]),
    ).toEqual(graded('720p', 'hdtv'));
    expect(pickBestQuality([{ quality: { oops: true }, hasFile: true }])).toBeNull();
  });

  it('returns null for no episodes and for all-file-less sets', () => {
    expect(pickBestQuality([])).toBeNull();
    expect(
      pickBestQuality([
        { quality: graded('1080p', 'web'), hasFile: false },
        { quality: null, hasFile: false },
      ]),
    ).toBeNull();
  });
});

describe('compareEpisodeNumbers', () => {
  it('orders numerically, not lexicographically', () => {
    const numbers = ['10', '2', '1', '21', '3'];
    expect([...numbers].sort(compareEpisodeNumbers)).toEqual(['1', '2', '3', '10', '21']);
  });

  it('sorts a multi-episode range by its start, right after the plain number', () => {
    expect(['5', '5-6', '4'].sort(compareEpisodeNumbers)).toEqual(['4', '5', '5-6']);
  });

  it('sorts unparseable numbers last, deterministically by text', () => {
    expect(['special', '10', '2'].sort(compareEpisodeNumbers)).toEqual(['2', '10', 'special']);
    expect(compareEpisodeNumbers('a', 'b')).toBeLessThan(0);
    expect(compareEpisodeNumbers('5-6', '5-6')).toBe(0);
  });
});

describe('toDetailEpisodeDto', () => {
  it('derives hasFile and ISO air dates and passes a graded quality through', () => {
    const dto = toDetailEpisodeDto(
      detailEpisodeRow({
        filePath: '/tv/Inside Job/Season 01/Inside Job S01E01.mkv',
        quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
      }),
    );
    expect(dto).toEqual({
      episodeId: 'ep-1',
      seasonNumber: 1,
      episodeNumber: '1',
      title: ' Pilot ',
      airDate: '2021-10-22T00:00:00.000Z',
      stillUrl: null,
      hasFile: true,
      quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
    });
  });

  it('reports a malformed quality slot as null instead of guessing (#112 rule)', () => {
    for (const quality of [{ oops: true }, { resolution: '4K', source: 'web', gradedFrom: 'filename' }, '1080p']) {
      expect(toDetailEpisodeDto(detailEpisodeRow({ quality })).quality).toBeNull();
    }
  });

  it('reports null air dates and no file as they are', () => {
    const dto = toDetailEpisodeDto(detailEpisodeRow({ airDate: null }));
    expect(dto.airDate).toBeNull();
    expect(dto.hasFile).toBe(false);
  });
});

describe('groupSeasons', () => {
  it('groups by season and orders each season for display', () => {
    const seasons = groupSeasons([
      detailEpisodeRow({ episodeId: 'ep-10', seasonNumber: 1, episodeNumber: '10' }),
      detailEpisodeRow({ episodeId: 'ep-2', seasonNumber: 2, episodeNumber: '1' }),
      detailEpisodeRow({ episodeId: 'ep-1', seasonNumber: 1, episodeNumber: '2' }),
      detailEpisodeRow({ episodeId: 'ep-3', seasonNumber: 0, episodeNumber: '1' }),
    ]);
    expect(seasons.map((season) => season.seasonNumber)).toEqual([0, 1, 2]);
    expect(seasons[1]?.episodes.map((episode) => episode.episodeNumber)).toEqual(['2', '10']);
    expect(seasons[0]?.episodes.map((episode) => episode.episodeId)).toEqual(['ep-3']);
  });

  it('returns an empty tree for no episodes', () => {
    expect(groupSeasons([])).toEqual([]);
  });
});

describe('toSeriesListItemDto / toSeriesDetailDto', () => {
  it('serializes the grid row with ISO first-air date, stats and best quality', () => {
    const dto = toSeriesListItemDto(
      entry({
        firstAiredAt: new Date('2021-10-22T00:00:00.000Z'),
        stats: { total: 3, aired: 2, withFile: 1, missing: 0 },
        bestQuality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
      }),
    );
    expect(dto).toEqual({
      id: 'series-1',
      title: 'Inside Job',
      tmdbId: 97727,
      monitored: true,
      qualityProfileId: null,
      qualityProfileName: null,
      posterUrl: null,
      backdropUrl: null,
      backdropUrlLarge: null,
      status: 'Returning Series',
      network: 'Netflix',
      firstAiredAt: '2021-10-22T00:00:00.000Z',
      stats: { total: 3, aired: 2, withFile: 1, missing: 0 },
      bestQuality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
    });
  });

  it('keeps the needs-identify, default-profile and ungraded states nullable', () => {
    const dto = toSeriesListItemDto(entry({ tmdbId: null }));
    expect(dto.tmdbId).toBeNull();
    expect(dto.qualityProfileId).toBeNull();
    expect(dto.qualityProfileName).toBeNull();
    expect(dto.bestQuality).toBeNull();
  });

  it('serves a TMDB-unmatched series backdrop from a linked episode item (#586 review)', () => {
    // The series row carries no item link of its own — the store resolves
    // one episode whose media item has a backdrop, and the DTO serves it
    // through the proxy at the tile and featured widths.
    const dto = toSeriesListItemDto(
      entry({
        tmdbId: null,
        backdropPath: null,
        mediaItemId: 'mi-ep-3',
        mediaItemBackdropKey: 'tag-show-backdrop',
      }),
    );
    expect(dto.backdropUrl).toBe(
      '/api/v1/media-servers/items/mi-ep-3/artwork?type=backdrop&width=780',
    );
    expect(dto.backdropUrlLarge).toBe(
      '/api/v1/media-servers/items/mi-ep-3/artwork?type=backdrop&width=1280',
    );

    // The same fallback rides the detail surface.
    const detail = toSeriesDetailDto({
      series: seriesRow({
        tmdbId: null,
        mediaItemId: 'mi-ep-3',
        mediaItemBackdropKey: 'tag-show-backdrop',
      }),
      stats: { total: 0, aired: 0, withFile: 0, missing: 0 },
      bestQuality: null,
      episodes: [],
    });
    expect(detail.backdropUrl).toBe(dto.backdropUrl);
    expect(detail.backdropUrlLarge).toBe(dto.backdropUrlLarge);
  });

  it('lets the stored TMDB backdrop win and answers null without one (#586)', () => {
    // A matched series keeps its TMDB backdrop even with a linked item.
    const matched = toSeriesListItemDto(
      entry({
        backdropPath: '/inside-job.jpg',
        mediaItemId: 'mi-ep-3',
        mediaItemBackdropKey: 'tag-show-backdrop',
      }),
    );
    expect(matched.backdropUrl).toBe('https://image.tmdb.org/t/p/w780/inside-job.jpg');
    expect(matched.backdropUrlLarge).toBe('https://image.tmdb.org/t/p/w1280/inside-job.jpg');
    // No TMDB backdrop and no episode item with one — null, never a URL
    // the web only learns is broken from a failed picture.
    const none = toSeriesListItemDto(entry());
    expect(none.backdropUrl).toBeNull();
    expect(none.backdropUrlLarge).toBeNull();
  });

  it('extends the list shape with overview, path and the seasons tree', () => {
    const dto = toSeriesDetailDto({
      series: seriesRow({
        qualityProfileId: 'qp-1',
        qualityProfileName: 'HD',
        path: '/tv/Inside Job',
      }),
      stats: { total: 1, aired: 1, withFile: 0, missing: 0 },
      bestQuality: { resolution: '720p', source: 'web', gradedFrom: 'filename' },
      episodes: [detailEpisodeRow()],
    });
    expect(dto.overview).toBe('A conspiracy-theory action comedy.');
    expect(dto.path).toBe('/tv/Inside Job');
    expect(dto.qualityProfileName).toBe('HD');
    expect(dto.bestQuality).toEqual({
      resolution: '720p',
      source: 'web',
      gradedFrom: 'filename',
    });
    expect(dto.seasons).toEqual([
      {
        seasonNumber: 1,
        episodes: [
          {
            episodeId: 'ep-1',
            seasonNumber: 1,
            episodeNumber: '1',
            title: ' Pilot ',
            airDate: '2021-10-22T00:00:00.000Z',
            stillUrl: null,
            hasFile: false,
            quality: null,
          },
        ],
      },
    ]);
    // The list-item surface rides along untouched.
    expect(dto.title).toBe('Inside Job');
    expect(dto.stats).toEqual({ total: 1, aired: 1, withFile: 0, missing: 0 });
  });
});

describe('a series in parts (issue #590)', () => {
  const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

  it('counts the episodes and the missing ones per season, specials first', () => {
    expect(
      summarizeSeasons([
        { seasonNumber: 2, missing: true },
        { seasonNumber: 0, missing: false },
        { seasonNumber: 1, missing: false },
        { seasonNumber: 2, missing: false },
      ]),
    ).toEqual([
      { seasonNumber: 0, episodes: 1, missing: 0 },
      { seasonNumber: 1, episodes: 1, missing: 0 },
      { seasonNumber: 2, episodes: 2, missing: 1 },
    ]);
  });

  it.each([
    ['the newest episode that has aired', [[1, '2020-01-01'], [2, '2021-01-01'], [3, '2027-06-01']], 2],
    ['the later of two seasons released on one day', [[2, '2021-01-01'], [1, '2021-01-01']], 2],
    ['a regular season, though a special is newer', [[1, '2020-01-01'], [0, '2022-01-01']], 1],
    ['the specials when there is nothing else', [[0, '2022-01-01']], 0],
    ['the first season before anything has aired', [[2, null], [1, '2027-01-01']], 1],
    ['no season without episodes', [], null],
  ] as [string, [number, string | null][], number | null][])('opens on %s', (_name, rows, season) => {
    const episodes = rows.map(([seasonNumber, date]) => ({
      seasonNumber,
      airDate: date === null ? null : day(date),
    }));
    expect(pickNewestSeason(episodes, NOW)).toBe(season);
  });

  it('gives each episode of a season one state, in display order', () => {
    const past = day('2026-01-01');
    const season = toSeasonDto(
      1,
      [
        { ...detailEpisodeRow({ episodeNumber: '10', airDate: null }), missing: false, canPlay: false },
        { ...detailEpisodeRow({ episodeNumber: '2', airDate: past }), missing: true, canPlay: false },
        { ...detailEpisodeRow({ episodeNumber: '3', airDate: past }), missing: false, canPlay: false },
        { ...detailEpisodeRow({ episodeNumber: '4', airDate: day('2027-01-01') }), missing: false, canPlay: false },
        // A file counts, whatever the date says.
        { ...detailEpisodeRow({ episodeNumber: '1', airDate: null, mediaItemId: 'mi' }), missing: false, canPlay: false },
      ],
      NOW,
    );
    expect(season.episodes.map((episode) => [episode.episodeNumber, episode.state])).toEqual([
      ['1', 'inLibrary'],
      ['2', 'missing'],
      ['3', 'untracked'],
      ['4', 'notAired'],
      ['10', 'notAired'],
    ]);
  });

  it('tells a file that only the media server has from one that Mediarr can play (#612)', () => {
    const row = { ...detailEpisodeRow({ mediaItemId: 'mi' }), missing: false };
    const season = toSeasonDto(1, [{ ...row, canPlay: false }], NOW);
    expect(season.episodes[0]).toMatchObject({ state: 'inLibrary', canPlay: false });
    expect(toSeasonDto(1, [{ ...row, canPlay: true }], NOW).episodes[0]?.canPlay).toBe(true);
  });
});
