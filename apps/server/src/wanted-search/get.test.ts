import { describe, expect, it, vi } from 'vitest';
import type { IndexerRelease } from '@mediarr/shared';
import { DownloadClientError } from '../download-clients/service.js';
import { GrabError } from '../grabs/service.js';
import type { DownloadGrabRowWithClient } from '../grabs/store.js';
import type { IndexerRow } from '../indexers/store.js';
import { bookWantedSweep } from '../book-wanted/search.js';
import { movieWantedSweep, runMovieWantedSearch } from '../movie-wanted/search.js';
import type { MovieWantedRow } from '../movie-wanted/store.js';
import { musicWantedSweep } from '../music-wanted/search.js';
import type { QualityProfileRow } from '../quality-profiles/store.js';
import { tvWantedSweep } from '../tv-wanted/search.js';
import { withBestRelease } from './best-release.js';
import {
  createModuleGet,
  createWantedGets,
  type ModuleGet,
  type WantedGetDeps,
  type WantedGetJob,
} from './get.js';
import { createGetTracker } from './get-tracker.js';
import { createGrabLock } from './grab-lock.js';
import { oneAtATime } from './one-at-a-time.js';
import { ASKED_AT } from './queue.js';
import { WANTED_SEARCH_INTERVAL_MS } from './sweep.js';

/** Get, Upgrade and Get all (#595) with the real sweep, and a grab store that remembers. */

const MAGNET = 'magnet:?xt=urn:btih:ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12';
const GRADED = (resolution: string, source = 'web') => ({
  resolution, source, gradedFrom: 'filename',
});

function release(title: string, overrides: Partial<IndexerRelease> = {}): IndexerRelease {
  return {
    title, size: 1, seeders: 5, leechers: 0, downloadUrl: MAGNET, guid: title, category: 2040,
    ...overrides,
  };
}

function setup({
  releases = [release('Heat.1995.1080p.WEB-DL.x264')],
  files = [],
  asked = false,
}: { releases?: IndexerRelease[]; files?: unknown[]; asked?: boolean } = {}) {
  const row: MovieWantedRow = {
    movieId: 'm1', title: 'Heat', year: 1995, qualityProfileId: null,
    lastWantedSearchAt: asked ? ASKED_AT : null,
  };
  const open = new Map<string, 'sent' | 'failed'>();
  const profile = {
    qualities: [
      { resolution: '2160p', source: 'web' },
      { resolution: '1080p', source: 'web' },
      { resolution: '720p', source: 'web' },
    ],
    upgradeAllowed: true,
  } as unknown as QualityProfileRow;
  const grab = vi.fn(async () => {
    open.set('m1', 'sent');
    return {} as DownloadGrabRowWithClient;
  });
  const search = vi.fn(async () => ({
    results: releases, errors: [] as { indexerId: string; code: string }[],
  }));
  const markSearched = vi.fn(async () => {});
  const deps = {
    grabLock: createGrabLock(),
    getTracker: createGetTracker(),
    wantedStore: {
      listWanted: async (_now: Date, _before: Date, _limit: number, exclude: ReadonlySet<string>) =>
        exclude.has('m1') ? [] : [row],
      getTarget: vi.fn(async (id: string) =>
        id === 'm1' ? { row, lacksFile: files.length === 0, qualities: files } : null,
      ),
      ask: vi.fn(async () => 3),
      askedIds: async () => (asked ? ['m1'] : []),
      markSearched,
    },
    grabStore: {
      grabsByGuids: async () => new Map(),
      inFlightMovieIds: async () => new Set(open.keys()),
      openGrabs: async () => new Map(open),
      recentlyImportedIds: vi.fn(async () => new Set<string>()),
    },
    grabService: { grab, checkClient: vi.fn(async () => {}) },
    indexerSearch: { search },
    indexerStore: { list: vi.fn(async () => [{ enabled: true } as IndexerRow]) },
    profileStore: { getById: async () => null, getDefault: vi.fn(async () => profile) },
  } satisfies WantedGetDeps & Parameters<typeof runMovieWantedSearch>[0];
  const logger = { warn: vi.fn() };
  const get = createModuleGet(movieWantedSweep(deps), deps, logger);
  return {
    deps, get, grab, search, markSearched, open, profile,
    sweep: () => runMovieWantedSearch(deps, logger),
  };
}

describe('Get', () => {
  it('grabs what the sweep would, and records the search', async () => {
    const { get, grab, markSearched } = setup();
    expect(await get.run('m1', false)).toBeNull();
    expect(grab).toHaveBeenCalledWith(
      expect.objectContaining({ movieId: 'm1', title: 'Heat.1995.1080p.WEB-DL.x264' }),
    );
    expect(markSearched).toHaveBeenCalledWith(['m1'], expect.any(Date));
    expect(await get.list()).toEqual([{ id: 'm1', state: 'grabbed', reason: null }]);
  });

  it('grabs once when the sweep looks for the same title at the same time', async () => {
    const { get, grab, search, sweep } = setup();
    // Neither search answers before both have started.
    let started = 0;
    let release: () => void = () => {};
    const both = new Promise<void>((resolve) => (release = resolve));
    const answer = search.getMockImplementation()!;
    search.mockImplementation(async () => {
      started += 1;
      if (started === 2) release();
      await both;
      return answer();
    });
    const [byHand, summary] = await Promise.all([get.run('m1', false), sweep()]);
    expect(search).toHaveBeenCalledTimes(2);
    expect(grab).toHaveBeenCalledTimes(1);
    expect(byHand).toBeNull();
    expect(summary).toMatchObject({ searched: 1, errors: 0 });
  });

  it('does not search for a title that is on its way', async () => {
    const { get, open, search } = setup();
    open.set('m1', 'sent');
    expect(await get.run('m1', false)).toBeNull();
    expect(search).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing suitable', (s) => s.search.mockResolvedValue({ results: [release('Ronin.1998.1080p.WEB-DL')], errors: [] }), 'nothing_found'],
    ['every indexer down', (s) => s.search.mockResolvedValue({ results: [], errors: [{ indexerId: 'i', code: 'timeout' }] }), 'indexers_failed'],
    ['some indexers down', (s) => {
      s.deps.indexerStore.list.mockResolvedValue([{ enabled: true }, { enabled: true }] as IndexerRow[]);
      s.search.mockResolvedValue({ results: [], errors: [{ indexerId: 'i', code: 'timeout' }] });
    }, 'some_indexers_failed'],
    ['only disabled indexers', (s) => s.deps.indexerStore.list.mockResolvedValue([{ enabled: false } as IndexerRow]), 'no_indexer'],
    ['no download client', (s) => s.grab.mockRejectedValue(new GrabError(400, 'no_default_client')), 'no_default_client'],
    ['a client that is down', (s) => s.grab.mockRejectedValue(new DownloadClientError(502, 'unreachable')), 'client_failed'],
    ['a client that refuses', (s) => s.grab.mockRejectedValue(new DownloadClientError(502, 'add_rejected')), 'release_refused'],
    ['an import that failed here', (s) => void s.open.set('m1', 'failed'), 'import_failed'],
    ['a fault of the server', (s) => s.search.mockRejectedValue(new Error('boom')), 'internal_error'],
  ] satisfies [string, (s: ReturnType<typeof setup>) => unknown, string][])(
    'gives the reason: %s',
    async (_name, arrange, reason) => {
      const s = setup();
      arrange(s);
      expect(await s.get.run('m1', false)).toBe(reason);
    },
  );

  it('leaves a title to the sweep when no indexer answered', async () => {
    const { get, search, markSearched } = setup();
    search.mockResolvedValue({ results: [], errors: [{ indexerId: 'i', code: 'timeout' }] });
    await get.run('m1', false);
    expect(markSearched).not.toHaveBeenCalled();
  });

  it('knows titles that are gone or have a file', async () => {
    expect(await setup().get.run('other', false)).toBe('gone');
    expect(await setup({ files: [GRADED('720p')] }).get.run('m1', false)).toBe('has_file');
  });
});

describe('Upgrade', () => {
  it('takes the best quality among the better ones, before the seeders', async () => {
    const { get, grab, markSearched } = setup({
      files: [GRADED('720p')],
      releases: [
        release('Heat.1995.720p.WEB-DL.x264', { seeders: 900 }),
        release('Heat.1995.1080p.WEB-DL.x264', { seeders: 90 }),
        release('Heat.1995.2160p.WEB-DL.x264', { seeders: 9 }),
      ],
    });
    expect(await get.run('m1', true)).toBeNull();
    expect(grab).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Heat.1995.2160p.WEB-DL.x264' }),
    );
    // The sweep doesn't look for it, so there is nothing to put off.
    expect(markSearched).not.toHaveBeenCalled();
  });

  it('does not grab the same quality or a worse one', async () => {
    const { get, grab } = setup({
      files: [GRADED('1080p')],
      releases: [release('Heat.1995.1080p.WEB-DL.x264'), release('Heat.1995.720p.WEB-DL.x264')],
    });
    expect(await get.run('m1', true)).toBe('nothing_found');
    expect(grab).not.toHaveBeenCalled();
  });

  it('searches only when the profile wants something better', async () => {
    const best = setup({ files: [GRADED('2160p')] });
    expect(await best.get.run('m1', true)).toBe('nothing_better_wanted');
    const ungraded = setup({ files: [null] });
    expect(await ungraded.get.run('m1', true)).toBe('nothing_better_wanted');
    const notAllowed = setup({ files: [GRADED('720p')] });
    notAllowed.profile.upgradeAllowed = false;
    expect(await notAllowed.get.run('m1', true)).toBe('nothing_better_wanted');
    expect(best.search).not.toHaveBeenCalled();
  });

  it('never makes a track of an album worse', async () => {
    const { deps } = setup();
    const row = {
      albumId: 'a1', albumTitle: 'The Planets', artistName: 'Gustav Holst',
      artistQualityProfileId: null, lastWantedSearchAt: null,
    };
    const track = (format: string) => ({ format, bitrateKbps: null, gradedFrom: 'filename' });
    const albumDeps = {
      ...deps,
      wantedStore: {
        ...deps.wantedStore,
        listWanted: async () => [row],
        getTarget: async () => ({ row, lacksFile: false, qualities: [track('flac'), track('mp3')] }),
      },
      grabStore: {
        ...deps.grabStore,
        inFlightAlbumIds: async () => new Set<string>(),
      },
      profileStore: {
        getById: async () => null,
        getDefault: async () =>
          ({
            qualities: ['flac', 'aac', 'mp3'].map((format) => ({ format })),
            upgradeAllowed: true,
          }) as unknown as QualityProfileRow,
      },
    };
    const get = createModuleGet(musicWantedSweep(albumDeps), albumDeps, { warn: vi.fn() });
    // Better than the MP3, but worse than the FLAC next to it.
    deps.indexerSearch.search.mockResolvedValue({
      results: [release('Gustav Holst - The Planets [AAC]')], errors: [],
    });
    expect(await get.run('a1', true)).toBe('nothing_found');
    deps.indexerSearch.search.mockResolvedValue({
      results: [release('Gustav Holst - The Planets [FLAC]')], errors: [],
    });
    expect(await get.run('a1', true)).toBeNull();
  });
});

describe('Upgrade, when the files are read again before the grab', () => {
  const track = (format: string) => ({ format, bitrateKbps: null, gradedFrom: 'filename' });
  /** An album whose files are `before` at first, and `after` once the search is done. */
  function upgrade(before: unknown[], after: unknown[] | null) {
    const { deps, grab } = setup({ releases: [release('Gustav Holst - The Planets [FLAC]')] });
    const row = {
      albumId: 'a1', albumTitle: 'The Planets', artistName: 'Gustav Holst',
      artistQualityProfileId: null, lastWantedSearchAt: null,
    };
    let reads = 0;
    const albumDeps = {
      ...deps,
      wantedStore: {
        ...deps.wantedStore,
        listWanted: async () => [row],
        getTarget: async () => {
          reads += 1;
          const qualities = reads === 1 ? before : after;
          return qualities && { row, lacksFile: false, qualities };
        },
      },
      grabStore: { ...deps.grabStore, inFlightAlbumIds: async () => new Set<string>() },
      profileStore: {
        getById: async () => null,
        getDefault: async () =>
          ({
            qualities: ['flac', 'mp3'].map((format) => ({ format })),
            upgradeAllowed: true,
          }) as unknown as QualityProfileRow,
      },
    };
    const get = createModuleGet(musicWantedSweep(albumDeps), albumDeps, { warn: vi.fn() });
    return { deps, grab, run: () => get.run('a1', true) };
  }

  it('grabs whatever order they come in', async () => {
    const { grab, run } = upgrade([track('flac'), track('mp3')], [track('mp3'), track('flac')]);
    expect(await run()).toBeNull();
    expect(grab).toHaveBeenCalledTimes(1);
  });

  it('says so when a file that arrived meanwhile is as good', async () => {
    const { grab, run } = upgrade([track('mp3')], [track('flac')]);
    expect(await run()).toBe('nothing_better_wanted');
    expect(grab).not.toHaveBeenCalled();
  });

  it('says so when the title is gone', async () => {
    const { grab, run } = upgrade([track('mp3')], null);
    expect(await run()).toBe('gone');
    expect(grab).not.toHaveBeenCalled();
  });

  it('does not grab again what was imported during the search', async () => {
    const { deps, grab, run } = upgrade([track('flac'), track('mp3')], [track('flac'), track('mp3')]);
    deps.grabStore.recentlyImportedIds.mockResolvedValue(new Set(['a1']));
    expect(await run()).toBeNull();
    expect(grab).not.toHaveBeenCalled();
  });
});

describe('Upgrade of a book', () => {
  it('goes by the best edition, since the old ones stay', async () => {
    const { deps } = setup({ releases: [release('Andy Weir - The Martian [EPUB]')] });
    const row = {
      bookId: 'b1', bookTitle: 'The Martian', authorName: 'Andy Weir',
      authorQualityProfileId: null, lastWantedSearchAt: null,
    };
    const edition = (format: string) => ({ format, gradedFrom: 'filename' });
    const run = (qualities: unknown[], allowed = ['epub', 'mobi']) => {
      const bookDeps = {
        ...deps,
        wantedStore: {
          ...deps.wantedStore,
          listWanted: async () => [row],
          getTarget: async () => ({ row, lacksFile: false, qualities }),
        },
        grabStore: {
          ...deps.grabStore,
          inFlightBookIds: async () => new Set<string>(),
        },
        profileStore: {
          getById: async () => null,
          getDefault: async () =>
            ({
              qualities: allowed.map((format) => ({ format })),
              upgradeAllowed: true,
            }) as unknown as QualityProfileRow,
        },
      };
      return createModuleGet(bookWantedSweep(bookDeps), bookDeps, { warn: vi.fn() }).run('b1', true);
    };
    expect(await run([edition('mobi'), edition('epub')])).toBe('nothing_better_wanted');
    expect(await run([null])).toBe('nothing_better_wanted');
    // The PDF could be better, but the book has the format that comes first (#763).
    const kindle = ['azw3', 'epub', 'pdf'];
    expect(await run([edition('pdf'), edition('azw3')], kindle)).toBe('nothing_better_wanted');
    expect(deps.indexerSearch.search).not.toHaveBeenCalled();
    expect(await run([edition('mobi'), null])).toBeNull();
  });
});

describe('episodes', () => {
  function episode(episodeNumber: string, files: unknown[], releases: IndexerRelease[]) {
    const { deps } = setup({ releases });
    const row = {
      episodeId: 'e1', episodeNumber, seasonNumber: 1, seriesId: 's1', seriesTitle: 'Show',
      qualityProfileId: null, lastWantedSearchAt: null,
    };
    const tvDeps = {
      ...deps,
      wantedStore: {
        ...deps.wantedStore,
        listWanted: async () => [row],
        missingEpisodeIds: async () => ['e1', 'e2'],
        episodeId: async (_series: string, season: number, number: number) =>
          season === 1 && String(number) === episodeNumber ? 'e1' : null,
        getTarget: async () => ({ row, lacksFile: files.length === 0, qualities: files }),
      },
      grabStore: {
        ...deps.grabStore,
        inFlightEpisodeIds: async () => new Set<string>(),
      },
    };
    return createModuleGet(tvWantedSweep(tvDeps), tvDeps, { warn: vi.fn() });
  }

  it('cannot search for a row of several episodes', async () => {
    expect(await episode('5-6', [], []).run('e1', false)).toBe('several_episodes');
  });

  it('gets a double episode, but does not upgrade with one', async () => {
    const double = [release('Show.S01E01E02.1080p.WEB-DL.x264')];
    expect(await episode('1', [], double).run('e1', false)).toBeNull();
    expect(await episode('1', [GRADED('720p')], double).run('e1', true)).toBe('nothing_found');
  });

  it('have a best release when the search on the series names one of them (#763)', async () => {
    const found = [release('Show.S01E02.1080p.WEB-DL.x264'), release('Show.S01E01.1080p.WEB-DL.x264')];
    const { best } = episode('1', [], []);
    expect(await best('s1', 'Show S01E01', found)).toBe(found[1]);
    for (const query of ['Show', 'Show S01E07', 'Show S01E01E02']) {
      expect(await best('s1', query, found)).toBeNull();
    }
  });
});

describe('the best release of a search by hand (#763)', () => {
  const low = release('Heat.1995.720p.WEB-DL.x264', { seeders: 900 });
  const high = release('Heat.1995.1080p.WEB-DL.x264', { seeders: 2 });
  const other = release('Ronin.1998.2160p.WEB-DL.x264', { seeders: 900 });

  it('is the one that Get takes', async () => {
    const { get, grab, search } = setup({ releases: [low, other, high] });
    expect(await get.best('m1', 'heat', [low, other, high])).toBe(high);
    expect(search).not.toHaveBeenCalled();
    await get.run('m1', false);
    expect(grab).toHaveBeenCalledWith(expect.objectContaining({ title: high.title }));
  });

  it('is an upgrade when the title has its file', async () => {
    expect(await setup({ files: [GRADED('720p')] }).get.best('m1', 'heat', [low, high])).toBe(high);
    expect(await setup({ files: [GRADED('1080p')] }).get.best('m1', 'heat', [low, high])).toBeNull();
    expect(await setup({ files: [GRADED('2160p')] }).get.best('m1', 'heat', [low, high])).toBeNull();
  });

  it('goes by the order of the profile, like Upgrade', async () => {
    const reordered = (files: unknown[], releases: IndexerRelease[]) => {
      const s = setup({ files, releases });
      s.profile.qualities = [
        { resolution: '1080p', source: 'web' },
        { resolution: '2160p', source: 'web' },
        { resolution: '720p', source: 'web' },
      ];
      return s;
    };
    const highest = release('Heat.1995.2160p.WEB-DL.x264', { seeders: 900 });
    // 1080p is what the profile asks for first, so 2160p is no improvement.
    const first = reordered([GRADED('1080p')], [highest]);
    expect(await first.get.best('m1', 'heat', [highest])).toBeNull();
    expect(await first.get.run('m1', true)).toBe('nothing_better_wanted');
    const last = reordered([GRADED('720p')], [highest, high]);
    expect(await last.get.best('m1', 'heat', [highest, high])).toBe(high);
    expect(await last.get.run('m1', true)).toBeNull();
    expect(last.grab).toHaveBeenCalledWith(expect.objectContaining({ title: high.title }));
  });

  it('is none while another release is on its way, or failed to import', async () => {
    const missing = setup();
    missing.open.set('m1', 'sent');
    expect(await missing.get.best('m1', 'heat', [low, high])).toBeNull();
    missing.open.set('m1', 'failed');
    expect(await missing.get.best('m1', 'heat', [low, high])).toBeNull();
    // Upgrade tries again after a failed import, so the mark does too.
    const upgrade = setup({ files: [GRADED('720p')] });
    upgrade.open.set('m1', 'failed');
    expect(await upgrade.get.best('m1', 'heat', [low, high])).toBe(high);
    upgrade.open.set('m1', 'sent');
    expect(await upgrade.get.best('m1', 'heat', [low, high])).toBeNull();
  });

  it('is none when a release of the title was sent without naming its item', async () => {
    const { get, deps } = setup();
    const verdict = (guid: string) =>
      new Map([[guid, { status: 'sent', reason: null, createdAt: new Date() }]]);
    deps.grabStore.grabsByGuids = async () => verdict(high.guid!);
    expect(await get.best('m1', 'heat', [low, high])).toBeNull();
    // What was sent for another title does not count.
    deps.grabStore.grabsByGuids = async (...[, guids]: unknown[]) =>
      (guids as string[]).includes(other.guid!) ? verdict(other.guid!) : new Map();
    expect(await get.best('m1', 'heat', [low, other, high])).toBe(high);
  });

  it('is none for an unknown title, or without a match', async () => {
    const { get } = setup();
    expect(await get.best('gone', 'heat', [high])).toBeNull();
    expect(await get.best('m1', 'heat', [other])).toBeNull();
  });

  it('comes with the search, and never costs its results', async () => {
    const { get, deps } = setup({ releases: [low, high] });
    const logger = { warn: vi.fn() };
    const { search } = withBestRelease(deps.indexerSearch, { movies: get } as never, logger);
    const query = { query: 'heat', mediaType: 'movies' };
    expect(await search({ ...query, titleId: 'm1' })).toMatchObject({ best: 1 });
    expect(await search(query)).not.toHaveProperty('best');
    expect(await search({ ...query, titleId: 'gone' })).not.toHaveProperty('best');
    deps.wantedStore.getTarget.mockRejectedValue(new Error('db'));
    expect(await search({ ...query, titleId: 'm1' })).toEqual({ results: [low, high], errors: [] });
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});

describe('Get all', () => {
  it('puts the titles in the queue of the sweep, and starts it', async () => {
    const { deps, get } = setup();
    const startSweep = vi.fn(async () => {});
    const gets = createWantedGets({ movies: get } as unknown as Record<'movies', ModuleGet> as never, {
      enqueue: vi.fn(), startSweep, whyNoSearch: async () => null,
    });
    expect(await gets.getAll('movies', { q: 'heat' })).toBe(3);
    expect(deps.wantedStore.ask).toHaveBeenCalledWith(
      { q: 'heat' }, expect.any(Date), expect.any(Date), new Set(),
    );
    expect(startSweep).toHaveBeenCalledWith('movies');
    deps.wantedStore.ask.mockResolvedValue(0);
    await gets.getAll('movies', {});
    expect(startSweep).toHaveBeenCalledTimes(1);
  });

  it.each(['searches_paused', 'no_media_folder'] as const)('says why the sweep would not run (#646): %s', async (reason) => {
    const { deps, get } = setup();
    const startSweep = vi.fn();
    const gets = createWantedGets({ movies: get } as never, {
      enqueue: vi.fn(), startSweep, whyNoSearch: async () => reason,
    });
    await expect(gets.getAll('movies', {})).rejects.toMatchObject({ code: reason });
    expect(deps.wantedStore.ask).not.toHaveBeenCalled();
    expect(startSweep).not.toHaveBeenCalled();
  });

  it('starts the sweep once per interval, however often it is pressed', async () => {
    const { get } = setup();
    let now = 0;
    const startSweep = vi.fn(async () => {});
    const gets = createWantedGets(
      { movies: get, tv: get } as never, { enqueue: vi.fn(), startSweep, whyNoSearch: async () => null }, () => now,
    );
    startSweep.mockRejectedValueOnce(new Error('redis'));
    await expect(gets.getAll('movies', {})).rejects.toThrow('redis');
    // One that could not start does not count.
    expect(await gets.getAll('movies', {})).toBe(3);
    expect(await gets.getAll('movies', { q: 'heat' })).toBe(3);
    expect(startSweep).toHaveBeenCalledTimes(2);
    await gets.getAll('tv', {});
    expect(startSweep).toHaveBeenCalledTimes(3);
    now = WANTED_SEARCH_INTERVAL_MS;
    await gets.getAll('movies', {});
    expect(startSweep).toHaveBeenCalledTimes(4);
  });

  it('forgets the failures of only the titles that it puts there', async () => {
    const { deps, get } = setup({ asked: true });
    deps.getTracker.finish('movies', 'm1', 'nothing_found');
    deps.getTracker.finish('movies', 'm2', 'nothing_found');
    await get.askForAll({});
    expect(await get.list()).toEqual([
      { id: 'm1', state: 'queued', reason: null },
      { id: 'm2', state: 'failed', reason: 'nothing_found' },
    ]);
  });

  it('shows what the sweep makes of the titles, and only of those', async () => {
    const waiting = setup({ asked: true, releases: [] });
    expect(await waiting.get.list()).toEqual([{ id: 'm1', state: 'queued', reason: null }]);
    await waiting.sweep();
    expect(await waiting.get.list()).toEqual([
      { id: 'm1', state: 'failed', reason: 'nothing_found' },
    ]);
    const notAsked = setup({ releases: [] });
    await notAsked.sweep();
    expect(await notAsked.get.list()).toEqual([]);
  });

  it('does not leave a title without a profile at the front of the queue', async () => {
    const { deps, get, markSearched, sweep } = setup({ asked: true });
    deps.profileStore.getDefault.mockResolvedValue(null as unknown as QualityProfileRow);
    await sweep();
    expect(markSearched).toHaveBeenCalledWith(['m1'], expect.any(Date));
    expect(await get.list()).toEqual([{ id: 'm1', state: 'failed', reason: 'no_profile' }]);
  });
});

describe('the background job', () => {
  function gets(s = setup()) {
    const jobs: WantedGetJob[] = [];
    const enqueue = vi.fn(async (job: WantedGetJob) => void jobs.push(job));
    return {
      ...s, jobs, enqueue,
      gets: createWantedGets({ movies: s.get } as never, {
        enqueue, startSweep: vi.fn(), whyNoSearch: async () => null,
      }),
    };
  }

  it('starts one search for two presses', async () => {
    const { gets: wanted, jobs } = gets();
    const both = await Promise.all([
      wanted.get('movies', 'm1', false),
      wanted.get('movies', 'm1', false),
    ]);
    expect(both).toEqual(Array(2).fill({ id: 'm1', state: 'searching', reason: null }));
    expect(jobs).toEqual([{ module: 'movies', id: 'm1', upgrade: false }]);
    await wanted.run(jobs[0]!);
    expect(await wanted.list('movies')).toEqual([{ id: 'm1', state: 'grabbed', reason: null }]);
  });

  it.each([
    ['no indexer', (s: ReturnType<typeof setup>) => s.deps.indexerStore.list.mockResolvedValue([]), 'no_indexer'],
    ['no client', (s: ReturnType<typeof setup>) => s.deps.grabService.checkClient.mockRejectedValue(new GrabError(400, 'no_default_client')), 'no_default_client'],
  ])('says at once that there is %s', async (_name, arrange, code) => {
    const { gets: wanted, enqueue, ...s } = gets();
    arrange(s);
    await expect(wanted.get('movies', 'm1', false)).rejects.toMatchObject({ status: 409, code });
    await expect(wanted.getAll('movies', {})).rejects.toMatchObject({ status: 409, code });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown title, and forgets a job that could not start', async () => {
    const { gets: wanted, enqueue } = gets();
    await expect(wanted.get('movies', 'other', false)).rejects.toMatchObject({ status: 404 });
    enqueue.mockRejectedValue(new Error('redis'));
    await expect(wanted.get('movies', 'm1', false)).rejects.toThrow('redis');
    expect(await wanted.list('movies')).toEqual([]);
  });
});

describe('the parts', () => {
  it('shows a failure for an hour', () => {
    let now = 0;
    const tracker = createGetTracker(() => now);
    tracker.finish('tv', 'e1', 'nothing_found');
    now = 60 * 60 * 1000;
    expect(tracker.list('tv').size).toBe(1);
    now += 1;
    expect(tracker.list('tv').size).toBe(0);
  });

  it('goes on after a grab that failed', async () => {
    const lock = createGrabLock();
    const first = lock('tv', () => Promise.reject(new Error('no')));
    const second = lock('tv', async () => 'yes');
    await expect(first).rejects.toThrow('no');
    expect(await second).toBe('yes');
  });

  it('runs a sweep once more for any calls during a run', async () => {
    let end: () => void = () => {};
    const run = vi.fn(() => new Promise<void>((resolve) => (end = resolve)));
    const sweep = oneAtATime(run);
    const first = sweep();
    await Promise.all([sweep(), sweep()]);
    expect(run).toHaveBeenCalledTimes(1);
    end();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    end();
    await first;
    expect(run).toHaveBeenCalledTimes(2);
  });
});
