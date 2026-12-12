import { describe, expect, it, vi } from 'vitest';
import type { TvEpisodeQuality } from '@mediarr/shared';
import { runTvRegrade } from './regrade.js';
import type { TvRegradeEpisodeRow, TvRegradeStore } from './regrade-store.js';

interface FakeState {
  rows: TvRegradeEpisodeRow[];
  /** Ids passed to updateEpisodeQuality, in call order. */
  updates: Array<{ id: string; quality: TvEpisodeQuality }>;
}

function fakeStore(state: Partial<FakeState> = {}): TvRegradeStore & { state: FakeState } {
  const full: FakeState = { rows: [], updates: [], ...state };
  const store: TvRegradeStore & { state: FakeState } = {
    state: full,
    listEpisodesWithFile: vi.fn(async () => full.rows),
    updateEpisodeQuality: vi.fn(async (id: string, quality: TvEpisodeQuality) => {
      full.updates.push({ id, quality });
      const row = full.rows.find((candidate) => candidate.id === id);
      if (row) {
        row.quality = quality;
      }
    }),
  };
  return store;
}

function row(
  id: string,
  filePath: string,
  quality: TvEpisodeQuality | null = null,
): TvRegradeEpisodeRow {
  return { id, filePath, quality };
}

describe('runTvRegrade', () => {
  it('grades previously ungraded scene-named files', async () => {
    const store = fakeStore({
      rows: [row('ep-1', '/tv/Show/Show.S01E01.1080p.WEB-DL.mkv')],
    });
    const summary = await runTvRegrade(store);

    expect(summary).toEqual({ episodesScanned: 1, episodesUpdated: 1, unparseable: 0 });
    expect(store.state.updates).toEqual([
      { id: 'ep-1', quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' } },
    ]);
  });

  it('leaves already-correct rows untouched (idempotent)', async () => {
    const store = fakeStore({
      rows: [
        row('ep-1', '/tv/Show/Show.S01E01.1080p.WEB-DL.mkv', {
          resolution: '1080p',
          source: 'web',
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runTvRegrade(store);

    expect(summary).toEqual({ episodesScanned: 1, episodesUpdated: 0, unparseable: 0 });
    expect(store.updateEpisodeQuality).not.toHaveBeenCalled();
  });

  it('corrects a stale stored quality when the file changed', async () => {
    const store = fakeStore({
      rows: [
        row('ep-1', '/tv/Show/Show.S01E01.720p.HDTV.mkv', {
          resolution: '1080p',
          source: 'web',
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runTvRegrade(store);

    expect(summary.episodesUpdated).toBe(1);
    expect(store.state.updates).toEqual([
      { id: 'ep-1', quality: { resolution: '720p', source: 'hdtv', gradedFrom: 'filename' } },
    ]);
  });

  it('never guesses or clears unparseable filenames', async () => {
    const store = fakeStore({
      rows: [
        // Never graded, no tokens: stays null.
        row('ep-1', '/tv/Show/Show.S01E01.mkv'),
        // One-sided tokens: still no grade.
        row('ep-2', '/tv/Show/Show.S01E02.1080p.mkv'),
        // Previously graded but the file is now unparseable: left as-is,
        // never cleared on a guess.
        row('ep-3', '/tv/Show/renamed-file.mkv', {
          resolution: '480p',
          source: 'dvd',
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runTvRegrade(store);

    expect(summary).toEqual({ episodesScanned: 3, episodesUpdated: 0, unparseable: 3 });
    expect(store.updateEpisodeQuality).not.toHaveBeenCalled();
    expect(store.state.rows.map((r) => r.quality)).toEqual([null, null, {
      resolution: '480p',
      source: 'dvd',
      gradedFrom: 'filename',
    }]);
  });

  it('reports an empty library as a zeroed summary', async () => {
    const summary = await runTvRegrade(fakeStore());
    expect(summary).toEqual({ episodesScanned: 0, episodesUpdated: 0, unparseable: 0 });
  });
});