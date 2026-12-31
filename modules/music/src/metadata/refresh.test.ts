import { describe, expect, it, vi } from 'vitest';
import type { MusicAlbumMetadata, MusicReleaseGroupSearchHit } from '@mediarr/shared';
import {
  DAILY_BACKFILL_ALBUMS,
  runMusicMetadataRefresh,
  runMusicReleaseGroupBackfill,
} from './refresh.js';
import { MusicMetadataError, type MusicMetadataProvider } from './types.js';
import type {
  AlbumReleaseDateValues,
  MusicRefreshRow,
  MusicRefreshStore,
  MusicUnmatchedAlbumRow,
} from './refresh-store.js';

function meta(overrides: Partial<MusicAlbumMetadata> = {}): MusicAlbumMetadata {
  return {
    releaseGroupId: 'group-1',
    title: 'Kind of Blue',
    disambiguation: null,
    firstReleaseYear: 1959,
    firstReleaseDate: '1959-08-17',
    coverArtUrl: null,
    releases: [],
    ...overrides,
  };
}

interface FakeState {
  albums: MusicRefreshRow[];
  updates: Array<{ albumId: string; releaseGroupId: string; values: AlbumReleaseDateValues }>;
  /** The albums the backfill sweep lists (#642). */
  unmatched: MusicUnmatchedAlbumRow[];
  /** The id writes the backfill made (#642). */
  idWrites: Array<{ albumId: string; releaseGroupId: string }>;
  /** Ids another album holds — the guard's refusals (#642). */
  heldIds: Set<string>;
}

function fakeStore(state: Partial<FakeState> = {}): MusicRefreshStore & { state: FakeState } {
  const full: FakeState = {
    albums: [],
    updates: [],
    unmatched: [],
    idWrites: [],
    heldIds: new Set(),
    ...state,
  };
  const store: MusicRefreshStore & { state: FakeState } = {
    state: full,
    listAddedAlbums: vi.fn(async () => []),
    listAlbumsWithReleaseGroup: vi.fn(async () => full.albums),
    updateAlbumReleaseDate: vi.fn(
      async (albumId: string, releaseGroupId: string, values: AlbumReleaseDateValues) => {
        full.updates.push({ albumId, releaseGroupId, values });
        return true;
      },
    ),
    listAlbumsWithoutReleaseGroup: vi.fn(async () => full.unmatched),
    setAlbumReleaseGroup: vi.fn(async (albumId: string, releaseGroupId: string) => {
      // The real guard (#642): an id another album holds is refused, and
      // the engine must count the refusal as a failure, never a match.
      if (full.heldIds.has(releaseGroupId)) {
        return false;
      }
      full.idWrites.push({ albumId, releaseGroupId });
      return true;
    }),
  };
  return store;
}

function albumRow(overrides: Partial<MusicRefreshRow> = {}): MusicRefreshRow {
  return { id: 'album-1', releaseGroupId: 'group-1', ...overrides };
}

function fakeProvider(
  getAlbum: MusicMetadataProvider['getAlbum'],
  searchReleaseGroups: MusicMetadataProvider['searchReleaseGroups'] = async () => [],
): MusicMetadataProvider {
  return {
    searchArtists: vi.fn().mockResolvedValue([]),
    getArtist: vi.fn().mockResolvedValue(null),
    searchReleaseGroups: vi.fn(searchReleaseGroups),
    listReleaseGroups: vi.fn().mockResolvedValue([]),
    getAlbum,
    getRelease: vi.fn().mockResolvedValue(null),
  };
}

describe('runMusicMetadataRefresh — release dates (#596)', () => {
  it('stores a day-precision date as the day and records its precision', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.state.updates).toEqual([
      {
        albumId: 'album-1',
        releaseGroupId: 'group-1',
        values: { firstReleaseDate: '1959-08-17', firstReleasePrecision: 'day' },
      },
    ]);
    expect(summary).toEqual({
      albumsScanned: 1,
      albumsRefreshed: 1,
      albumsFailed: 0,
      albumsUpdated: 1,
    });
  });

  it('keeps a year-only or month-only date as a placeholder with its precision', async () => {
    // The calendar places only 'day' rows (#596), so a year stays a year:
    // the placeholder date plus the precision is what says "not a day".
    const store = fakeStore({ albums: [albumRow()] });
    await runMusicMetadataRefresh(
      store,
      fakeProvider(async () => meta({ firstReleaseDate: '1994' })),
    );
    expect(store.state.updates[0]?.values).toEqual({
      firstReleaseDate: '1994-01-01',
      firstReleasePrecision: 'year',
    });

    const monthly = fakeStore({ albums: [albumRow()] });
    await runMusicMetadataRefresh(
      monthly,
      fakeProvider(async () => meta({ firstReleaseDate: 'March 1999' })),
    );
    expect(monthly.state.updates[0]?.values).toEqual({
      firstReleaseDate: '1999-03-01',
      firstReleasePrecision: 'month',
    });
  });

  it('writes the null pair when MusicBrainz reports no date — null is an answer', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    const summary = await runMusicMetadataRefresh(
      store,
      fakeProvider(async () => meta({ firstReleaseDate: null })),
    );

    expect(store.state.updates[0]?.values).toEqual({
      firstReleaseDate: null,
      firstReleasePrecision: null,
    });
    expect(summary.albumsUpdated).toBe(1);
  });

  it('follows a moved release date on the next run', async () => {
    // #596's acceptance case: the date moves, the calendar moves with it —
    // a successful run writes through instead of keeping the stale day.
    const store = fakeStore({ albums: [albumRow()] });
    await runMusicMetadataRefresh(
      store,
      fakeProvider(async () => meta({ firstReleaseDate: '1991-05-14' })),
    );
    await runMusicMetadataRefresh(
      store,
      fakeProvider(async () => meta({ firstReleaseDate: '1992-06-02' })),
    );

    expect(store.state.updates.map((update) => update.values.firstReleaseDate)).toEqual([
      '1991-05-14',
      '1992-06-02',
    ]);
    expect(store.state.updates[1]?.values.firstReleasePrecision).toBe('day');
  });

  it('never guesses: an unparseable value is the null pair', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    await runMusicMetadataRefresh(
      store,
      fakeProvider(async () => meta({ firstReleaseDate: 'sometime in the nineties' })),
    );

    expect(store.state.updates[0]?.values).toEqual({
      firstReleaseDate: null,
      firstReleasePrecision: null,
    });
  });
});

describe('runMusicMetadataRefresh — failure isolation', () => {
  it('counts an album the provider no longer knows as failed, never writes it', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(async () => null));

    expect(summary.albumsFailed).toBe(1);
    expect(summary.albumsRefreshed).toBe(0);
    expect(store.state.updates).toEqual([]);
  });

  it('keeps sweeping after one album hits a provider error', async () => {
    const store = fakeStore({
      albums: [albumRow({ id: 'album-1' }), albumRow({ id: 'album-2', releaseGroupId: 'group-2' })],
    });
    const getAlbum = vi.fn(async (releaseGroupId: string) => {
      if (releaseGroupId === 'group-1') throw new MusicMetadataError('rate_limited');
      return meta({ releaseGroupId: 'group-2', firstReleaseDate: '2001-02-26' });
    });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(getAlbum));

    expect(summary.albumsFailed).toBe(1);
    expect(summary.albumsRefreshed).toBe(1);
    expect(store.state.updates.map((update) => update.albumId)).toEqual(['album-2']);
  });

  it('fails the job loudly on anything that is not a provider error', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    await expect(
      runMusicMetadataRefresh(store, fakeProvider(async () => {
        throw new Error('bug');
      })),
    ).rejects.toThrow('bug');
  });

  it('does not count a write the store declined because the album was re-matched', async () => {
    const store = fakeStore({ albums: [albumRow()] });
    store.updateAlbumReleaseDate = vi.fn(async () => false);
    const summary = await runMusicMetadataRefresh(store, fakeProvider(async () => meta()));

    // The id the metadata was fetched for guards the write (#519's guard).
    expect(store.updateAlbumReleaseDate).toHaveBeenCalledWith(
      'album-1',
      'group-1',
      expect.anything(),
    );
    expect(summary).toMatchObject({ albumsRefreshed: 1, albumsUpdated: 0 });
  });
});

describe("runMusicMetadataRefresh — the review's run-shape rules (#596)", () => {
  it('leaves the cover art out — the refresh throws it away', async () => {
    // The CASA request would double the throttle-bound cost of a large
    // sweep for a value the refresh discards (#596 review).
    const store = fakeStore({ albums: [albumRow()] });
    const getAlbum = vi.fn(async () => meta());
    await runMusicMetadataRefresh(store, fakeProvider(getAlbum));

    expect(getAlbum).toHaveBeenCalledWith('group-1', { includeCoverArt: false });
  });

  it('forwards the daily cutoff to the store', async () => {
    // The daily scope (#596 review): the cutoff narrows the list to the
    // albums worth a daily look — dateless, or dated on/after the cutoff.
    const store = fakeStore();
    await runMusicMetadataRefresh(store, fakeProvider(async () => meta()), {
      cutoffDay: '2026-12-01',
    });

    expect(store.listAlbumsWithReleaseGroup).toHaveBeenCalledWith('2026-12-01', undefined);
  });

  it('asks for every album when there is no cutoff — the full sweep', async () => {
    const store = fakeStore();
    await runMusicMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.listAlbumsWithReleaseGroup).toHaveBeenCalledWith(undefined, undefined);
  });

  it('stops the run after three provider-down answers in a row, skipping the rest', async () => {
    // The identify job's #687 rule: while the provider cannot be reached,
    // every further album would fail the same way. The rest wait for the
    // next run.
    const store = fakeStore({
      albums: [
        albumRow({ id: 'a1', releaseGroupId: 'g1' }),
        albumRow({ id: 'a2', releaseGroupId: 'g2' }),
        albumRow({ id: 'a3', releaseGroupId: 'g3' }),
        albumRow({ id: 'a4', releaseGroupId: 'g4' }),
      ],
    });
    const getAlbum = vi.fn(async (releaseGroupId: string) => {
      if (releaseGroupId !== 'g4') throw new MusicMetadataError('timeout');
      return meta({ releaseGroupId: 'g4', firstReleaseDate: '2020-01-01' });
    });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(getAlbum));

    expect(getAlbum).toHaveBeenCalledTimes(3);
    expect(summary.albumsScanned).toBe(3);
    expect(summary.endedReason).toBe('timeout');
    expect(store.state.updates).toEqual([]);
  });

  it('does not stop on a per-album reason even three times — only provider-down answers count', async () => {
    const store = fakeStore({
      albums: [
        albumRow({ id: 'a1', releaseGroupId: 'g1' }),
        albumRow({ id: 'a2', releaseGroupId: 'g2' }),
        albumRow({ id: 'a3', releaseGroupId: 'g3' }),
      ],
    });
    const getAlbum = vi.fn(async () => {
      throw new MusicMetadataError('not_found');
    });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(getAlbum));

    expect(getAlbum).toHaveBeenCalledTimes(3);
    expect(summary.albumsFailed).toBe(3);
    expect(summary.endedReason).toBeUndefined();
  });

  it('stops between albums when the shutdown signal aborts, keeping a partial summary', async () => {
    // SIGTERM (#596 review): the run stops between two albums instead of
    // holding its worker through a whole sweep. The albums not asked keep
    // their dates.
    const store = fakeStore({
      albums: [
        albumRow({ id: 'a1', releaseGroupId: 'g1' }),
        albumRow({ id: 'a2', releaseGroupId: 'g2' }),
      ],
    });
    const controller = new AbortController();
    const getAlbum = vi.fn(async (releaseGroupId: string) => {
      if (releaseGroupId === 'g1') {
        controller.abort(); // the shutdown lands during the first album
        return meta({ releaseGroupId: 'g1', firstReleaseDate: '2020-01-01' });
      }
      return meta({ releaseGroupId: 'g2', firstReleaseDate: '2021-01-01' });
    });
    const summary = await runMusicMetadataRefresh(store, fakeProvider(getAlbum), {
      signal: controller.signal,
    });

    expect(getAlbum).toHaveBeenCalledTimes(1);
    expect(summary.albumsScanned).toBe(1);
    expect(summary.albumsUpdated).toBe(1);
    expect(store.state.updates.map((update) => update.albumId)).toEqual(['a1']);
  });
});

function unmatchedRow(overrides: Partial<MusicUnmatchedAlbumRow> = {}): MusicUnmatchedAlbumRow {
  return {
    id: 'album-1',
    title: 'OK Computer',
    artistName: 'Radiohead',
    year: 1997,
    ...overrides,
  };
}

function groupHit(overrides: Partial<MusicReleaseGroupSearchHit> = {}): MusicReleaseGroupSearchHit {
  return {
    releaseGroupId: 'group-1',
    title: 'OK Computer',
    disambiguation: null,
    firstReleaseYear: 1997,
    artistNames: ['Radiohead'],
    artistCredit: 'Radiohead',
    score: 100,
    ...overrides,
  };
}

describe('runMusicReleaseGroupBackfill — the ids that follow (#642)', () => {
  it('gives an album the release group a clear hit names, searched by artist and title', async () => {
    const store = fakeStore({ unmatched: [unmatchedRow()] });
    const searchReleaseGroups = vi.fn(async () => [groupHit()]);
    const summary = await runMusicReleaseGroupBackfill(
      store,
      fakeProvider(async () => null, searchReleaseGroups),
    );

    // The search is the album's one call — by the artist's name and the
    // album's title as the library spells them.
    expect(searchReleaseGroups).toHaveBeenCalledWith('Radiohead', 'OK Computer');
    expect(store.state.idWrites).toEqual([{ albumId: 'album-1', releaseGroupId: 'group-1' }]);
    expect(summary).toEqual({ albumsScanned: 1, albumsMatched: 1, albumsFailed: 0 });
  });

  it('matches only titles that fold to the album\'s — case, punctuation and accents are not what decides', async () => {
    // A deluxe edition is another album: the fold keeps its words, and
    // the title filter lets it through nowhere.
    const edition = fakeStore({ unmatched: [unmatchedRow()] });
    const editionSummary = await runMusicReleaseGroupBackfill(
      edition,
      fakeProvider(async () => null, async () => [
        groupHit({ title: 'OK Computer (Deluxe Edition)' }),
      ]),
    );
    expect(editionSummary).toEqual({ albumsScanned: 1, albumsMatched: 0, albumsFailed: 1 });
    expect(edition.state.idWrites).toEqual([]);

    // The fold itself matches: "Amélie" and "AMELIE" are one title.
    const folded = fakeStore({ unmatched: [unmatchedRow({ title: 'Amélie' })] });
    const foldedSummary = await runMusicReleaseGroupBackfill(
      folded,
      fakeProvider(async () => null, async () => [groupHit({ title: 'AMELIE' })]),
    );
    expect(foldedSummary.albumsMatched).toBe(1);
  });

  it('checks the credited artists against the album\'s, and rests on the query when the answer omits them', async () => {
    // A hit credited to another artist is another album's group.
    const other = fakeStore({ unmatched: [unmatchedRow()] });
    const otherSummary = await runMusicReleaseGroupBackfill(
      other,
      fakeProvider(async () => null, async () => [groupHit({ artistNames: ['The National'], artistCredit: 'The National' })]),
    );
    expect(otherSummary).toEqual({ albumsScanned: 1, albumsMatched: 0, albumsFailed: 1 });

    // A hit without credits rests on the title and the query's own artist
    // qualifier — the search asked for this artist's album.
    const none = fakeStore({ unmatched: [unmatchedRow()] });
    const noneSummary = await runMusicReleaseGroupBackfill(
      none,
      fakeProvider(async () => null, async () => [groupHit({ artistNames: [], artistCredit: null })]),
    );
    expect(noneSummary.albumsMatched).toBe(1);
  });

  it('breaks title ties by the tracked year — the same year wins, one apart stands alone', async () => {
    // The same year wins over a year-apart hit.
    const sameYear = fakeStore({ unmatched: [unmatchedRow()] });
    await runMusicReleaseGroupBackfill(
      sameYear,
      fakeProvider(async () => null, async () => [
        groupHit({ releaseGroupId: 'group-apart', firstReleaseYear: 1996 }),
        groupHit({ releaseGroupId: 'group-same', firstReleaseYear: 1997 }),
      ]),
    );
    expect(sameYear.state.idWrites).toEqual([
      { albumId: 'album-1', releaseGroupId: 'group-same' },
    ]);

    // A year-apart hit stands when nothing closer is there (#276's rule).
    const apart = fakeStore({ unmatched: [unmatchedRow()] });
    await runMusicReleaseGroupBackfill(
      apart,
      fakeProvider(async () => null, async () => [groupHit({ firstReleaseYear: 1996 })]),
    );
    expect(apart.state.idWrites).toEqual([{ albumId: 'album-1', releaseGroupId: 'group-1' }]);

    // An album the library dates by no year: a lone title-equal hit stands.
    const undated = fakeStore({ unmatched: [unmatchedRow({ year: null })] });
    await runMusicReleaseGroupBackfill(
      undated,
      fakeProvider(async () => null, async () => [groupHit({ firstReleaseYear: null })]),
    );
    expect(undated.state.idWrites).toEqual([{ albumId: 'album-1', releaseGroupId: 'group-1' }]);
  });

  it('never bridges a gap wider than a year, and a tie that survives is no match', async () => {
    // The album and the release group are the same entity: a year two off
    // is a wrong match, never a near one — the album waits for the next run.
    const wide = fakeStore({ unmatched: [unmatchedRow()] });
    const wideSummary = await runMusicReleaseGroupBackfill(
      wide,
      fakeProvider(async () => null, async () => [groupHit({ firstReleaseYear: 1995 })]),
    );
    expect(wideSummary.albumsFailed).toBe(1);
    expect(wide.state.idWrites).toEqual([]);

    // Two hits of the same title and year: ambiguity is #645's person's
    // business, not a coin flip.
    const tie = fakeStore({ unmatched: [unmatchedRow()] });
    const tieSummary = await runMusicReleaseGroupBackfill(
      tie,
      fakeProvider(async () => null, async () => [
        groupHit({ releaseGroupId: 'group-a', firstReleaseYear: 1997 }),
        groupHit({ releaseGroupId: 'group-b', firstReleaseYear: 1997 }),
      ]),
    );
    expect(tieSummary.albumsFailed).toBe(1);
    expect(tie.state.idWrites).toEqual([]);
  });

  it('counts a write the guard refused as a failure, never a match', async () => {
    // Another album holds the id: the guard's answer is a no-op, and the
    // album keeps no id for this run.
    const store = fakeStore({ unmatched: [unmatchedRow()], heldIds: new Set(['group-1']) });
    const summary = await runMusicReleaseGroupBackfill(
      store,
      fakeProvider(async () => null, async () => [groupHit()]),
    );
    expect(summary).toEqual({ albumsScanned: 1, albumsMatched: 0, albumsFailed: 1 });
    expect(store.state.idWrites).toEqual([]);
  });

  it('keeps sweeping after one album hits a provider error', async () => {
    const store = fakeStore({
      unmatched: [
        unmatchedRow({ id: 'album-1' }),
        unmatchedRow({ id: 'album-2', title: 'In Rainbows', year: 2007 }),
      ],
    });
    const searchReleaseGroups = vi.fn(async (_artistName: string, albumTitle: string) => {
      if (albumTitle === 'OK Computer') throw new MusicMetadataError('rate_limited');
      return [groupHit({ releaseGroupId: 'group-2', title: 'In Rainbows', firstReleaseYear: 2007 })];
    });
    const summary = await runMusicReleaseGroupBackfill(
      store,
      fakeProvider(async () => null, searchReleaseGroups),
    );

    expect(summary).toEqual({ albumsScanned: 2, albumsMatched: 1, albumsFailed: 1 });
    expect(store.state.idWrites).toEqual([{ albumId: 'album-2', releaseGroupId: 'group-2' }]);
  });

  it('fails the job loudly on anything that is not a provider error', async () => {
    const store = fakeStore({ unmatched: [unmatchedRow()] });
    await expect(
      runMusicReleaseGroupBackfill(store, fakeProvider(async () => null, async () => {
        throw new Error('bug');
      })),
    ).rejects.toThrow('bug');
  });

  it('stops the run after three provider-down answers in a row, skipping the rest', async () => {
    // The date sweep's #596 rule: while the provider cannot be reached,
    // every further search would fail the same way. The albums wait, and
    // the next run picks them up.
    const store = fakeStore({
      unmatched: [
        unmatchedRow({ id: 'a1', title: 'One' }),
        unmatchedRow({ id: 'a2', title: 'Two' }),
        unmatchedRow({ id: 'a3', title: 'Three' }),
        unmatchedRow({ id: 'a4', title: 'Four' }),
      ],
    });
    const searchReleaseGroups = vi.fn(async () => {
      throw new MusicMetadataError('timeout');
    });
    const summary = await runMusicReleaseGroupBackfill(
      store,
      fakeProvider(async () => null, searchReleaseGroups),
    );

    expect(searchReleaseGroups).toHaveBeenCalledTimes(3);
    expect(summary.albumsScanned).toBe(3);
    expect(summary.endedReason).toBe('timeout');
    expect(store.state.idWrites).toEqual([]);
  });

  it('does not stop on a per-album reason even three times — only provider-down answers count', async () => {
    const store = fakeStore({
      unmatched: [
        unmatchedRow({ id: 'a1', title: 'One' }),
        unmatchedRow({ id: 'a2', title: 'Two' }),
        unmatchedRow({ id: 'a3', title: 'Three' }),
      ],
    });
    const searchReleaseGroups = vi.fn(async () => {
      throw new MusicMetadataError('invalid_response');
    });
    const summary = await runMusicReleaseGroupBackfill(
      store,
      fakeProvider(async () => null, searchReleaseGroups),
    );

    expect(searchReleaseGroups).toHaveBeenCalledTimes(3);
    expect(summary.albumsFailed).toBe(3);
    expect(summary.endedReason).toBeUndefined();
  });

  it('stops between albums when the shutdown signal aborts, keeping a partial summary', async () => {
    const store = fakeStore({
      unmatched: [
        unmatchedRow({ id: 'a1', title: 'One' }),
        unmatchedRow({ id: 'a2', title: 'Two' }),
      ],
    });
    const controller = new AbortController();
    const searchReleaseGroups = vi.fn(async (_artistName: string, albumTitle: string) => {
      if (albumTitle === 'One') {
        controller.abort(); // the shutdown lands during the first search
        return [groupHit({ title: 'One' })];
      }
      return [groupHit({ releaseGroupId: 'group-2', title: 'Two' })];
    });
    const summary = await runMusicReleaseGroupBackfill(
      store,
      fakeProvider(async () => null, searchReleaseGroups),
      { signal: controller.signal },
    );

    expect(searchReleaseGroups).toHaveBeenCalledTimes(1);
    expect(summary.albumsScanned).toBe(1);
    expect(summary.albumsMatched).toBe(1);
    expect(store.state.idWrites).toEqual([{ albumId: 'a1', releaseGroupId: 'group-1' }]);
  });
});

describe('runMusicReleaseGroupBackfill — #714 review', () => {
  it('matches a joint credit that the tags write as one artist', async () => {
    const store = fakeStore({ unmatched: [unmatchedRow({ artistName: 'Jay-Z & Kanye West' })] });
    const hit = groupHit({
      artistNames: ['JAY‐Z', 'Kanye West'],
      artistCredit: 'JAY‐Z & Kanye West',
    });
    await runMusicReleaseGroupBackfill(store, fakeProvider(async () => null, async () => [hit]));
    expect(store.state.idWrites).toHaveLength(1);
  });

  it('tells titles made of symbols apart', async () => {
    const store = fakeStore({ unmatched: [unmatchedRow({ title: '+', year: null })] });
    const search = async () => [
      groupHit({ releaseGroupId: 'divide', title: '÷' }),
      groupHit({ releaseGroupId: 'plus', title: '+' }),
    ];
    await runMusicReleaseGroupBackfill(store, fakeProvider(async () => null, search));
    expect(store.state.idWrites).toEqual([{ albumId: 'album-1', releaseGroupId: 'plus' }]);
  });

  it('searches a share of a large library each day, and all of it within a few', async () => {
    const unmatched = Array.from({ length: 2 * DAILY_BACKFILL_ALBUMS + 500 }, (_, index) =>
      unmatchedRow({ id: `album-${index}`, title: `Album ${index}` }),
    );
    const searched = async (day?: Date) => {
      const titles: string[] = [];
      const search = async (_artist: string, title: string) => {
        titles.push(title);
        return [];
      };
      const store = fakeStore({ unmatched });
      await runMusicReleaseGroupBackfill(store, fakeProvider(async () => null, search), { day });
      return titles;
    };
    const days = await Promise.all(
      ['2026-12-30T01:00Z', '2026-12-31T01:00Z', '2027-01-01T01:00Z'].map((day) =>
        searched(new Date(day)),
      ),
    );
    for (const titles of days) {
      expect(titles.length).toBeLessThan(DAILY_BACKFILL_ALBUMS * 1.2);
    }
    expect(new Set(days.flat()).size).toBe(unmatched.length);
    // A retry on the same day goes over the same albums; the full refresh over all.
    expect(await searched(new Date('2026-12-30T20:00Z'))).toEqual(days[0]);
    expect(await searched()).toHaveLength(unmatched.length);
  });
});

describe('the runs over new albums', () => {
  it('ask the store for these albums alone', async () => {
    const store = fakeStore();
    const options = { albumIds: ['a', 'b'] };
    await runMusicReleaseGroupBackfill(store, fakeProvider(async () => null), options);
    await runMusicMetadataRefresh(store, fakeProvider(async () => null), options);
    expect(store.listAlbumsWithoutReleaseGroup).toHaveBeenCalledWith(['a', 'b']);
    expect(store.listAlbumsWithReleaseGroup).toHaveBeenCalledWith(undefined, ['a', 'b']);
  });

  it('say when not one album got an answer, however few they were', async () => {
    const down = async () => Promise.reject(new MusicMetadataError('unreachable'));
    const provider = fakeProvider(down, down);
    const unmatched = [{ id: 'a', title: 'A', artistName: 'B', year: null }];
    const store = fakeStore({ albums: [albumRow()], unmatched });
    expect((await runMusicReleaseGroupBackfill(store, provider)).unansweredReason).toBe('unreachable');
    expect((await runMusicMetadataRefresh(store, provider)).unansweredReason).toBe('unreachable');

    const getAlbum = vi.fn().mockResolvedValueOnce(meta()).mockImplementation(down);
    const two = fakeStore({ albums: [albumRow(), albumRow({ id: 'album-2' })] });
    expect(await runMusicMetadataRefresh(two, fakeProvider(getAlbum))).not.toHaveProperty(
      'unansweredReason',
    );
  });
});
