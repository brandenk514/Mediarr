import { describe, expect, it } from 'vitest';
import type { TorrentDto } from '@mediarr/shared';
import { describeDownloads, type DownloadGrab } from './downloads.js';

const torrent = (id: string, name: string, more: Partial<TorrentDto> = {}): TorrentDto => ({
  id, name, status: 'downloading', progress: 0.5, downloadPath: null, category: null,
  addedAt: null, completedAt: null, ...more,
});
const now = new Date('2026-12-29T12:00:00Z');
const grab = (title: string, torrentId: string | null): DownloadGrab => ({
  id: title, title, moduleId: 'tv', torrentId, createdAt: now,
});
const started = (torrents: TorrentDto[], grabs: DownloadGrab[]) =>
  describeDownloads(torrents, grabs, new Set(), now)
    .filter(({ startedByMediarr }) => startedByMediarr)
    .map(({ id }) => id);

describe('describeDownloads (#600)', () => {
  it('knows its own by their id, also by the v1 hash of a hybrid torrent', () => {
    const torrents = [torrent('v2', 'Heat', { infoHashV1: 'v1' }), torrent('b', 'Ronin')];
    expect(started(torrents, [grab('Heat', 'v1')])).toEqual(['v2']);
  });

  it('knows a new one by its name until the sweep has its id', () => {
    const torrents = [torrent('a', 'Show.S01E02'), torrent('b', 'Other')];
    expect(started(torrents, [grab('Show S01E02', null)])).toEqual(['a']);
    // Of two that look alike, neither is certain.
    expect(started([...torrents, torrent('c', 'Show-S01E02')], [grab('Show S01E02', null)])).toEqual([]);
  });

  it('reads the kind of media from the category', () => {
    const [radarr, none] = describeDownloads(
      [torrent('a', 'A', { category: 'radarr' }), torrent('b', 'B', { category: 'iso' })],
      [],
      new Set(),
    );
    expect([radarr?.moduleId, none?.moduleId]).toEqual(['movies', null]);
  });

  it('takes the kind from its own grab when the category says nothing', () => {
    const [own, other] = describeDownloads(
      [torrent('a', 'A', { category: 'my-shows' }), torrent('b', 'B', { category: 'my-shows' })],
      [grab('A', 'a')],
      new Set(),
      now,
    );
    expect([own?.moduleId, other?.moduleId]).toEqual(['tv', null]);
  });

  it('says which ones were imported', () => {
    const described = describeDownloads(
      [torrent('a', 'A'), torrent('b', 'B')],
      [],
      new Set(['b']),
    );
    expect(described.map(({ isImported }) => isImported)).toEqual([false, true]);
  });
});
