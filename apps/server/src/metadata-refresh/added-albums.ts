import type { Redis } from 'ioredis';
import {
  runMusicMetadataRefresh,
  runMusicReleaseGroupBackfill,
  type AddedAlbumsCursor,
  type MusicMetadataProvider,
  type MusicRefreshStore,
} from '@mediarr/module-music';
import type { Logger } from '../lib/logger.js';

const CURSOR_KEY = 'metadata-refresh:music-added-cursor';
const FIRST_ID = '00000000-0000-0000-0000-000000000000';

/**
 * How many albums one run takes: a few minutes' worth. A first scan can add
 * thousands, and the daily runs, the books and the manual refreshes would wait
 * for hours behind them; between two runs they get their turn.
 */
export const ADDED_ALBUMS_PER_RUN = 100;

/**
 * Up to which album the runs after a library scan have come. It is in Redis, so
 * that a restart goes on from there, however long the server was off, and no
 * album is asked for again because another one was added after it.
 */
export interface AddedAlbumsPosition {
  read(): Promise<AddedAlbumsCursor>;
  save(cursor: AddedAlbumsCursor): Promise<void>;
}

export function createAddedAlbumsPosition(
  redis: Pick<Redis, 'get' | 'set'>,
  now: () => Date = () => new Date(),
): AddedAlbumsPosition {
  return {
    async read() {
      // The first time it starts at the present: the daily run takes what was there before.
      const start: AddedAlbumsCursor = { createdAt: now().toISOString(), id: FIRST_ID };
      await redis.set(CURSOR_KEY, JSON.stringify(start), 'NX');
      const stored = await redis.get(CURSOR_KEY);
      return stored === null ? start : (JSON.parse(stored) as AddedAlbumsCursor);
    },
    async save(cursor) {
      await redis.set(CURSOR_KEY, JSON.stringify(cursor));
    },
  };
}

/**
 * `more`: there are albums left for another run. `unanswered`: MusicBrainz could
 * not be reached, and the same albums are to be tried again later.
 */
export type AddedAlbumsResult = 'done' | 'more' | 'unanswered' | 'interrupted';

/**
 * Looks up the next albums that came into the library: their release group,
 * and then their release date. The position moves on only once they are done.
 */
export async function runAddedAlbumsRefresh({
  store,
  provider,
  position,
  onAlbumsMatched,
  logger,
  signal,
}: {
  store: MusicRefreshStore;
  provider: MusicMetadataProvider;
  position: AddedAlbumsPosition;
  onAlbumsMatched: () => Promise<void>;
  logger: Pick<Logger, 'info'>;
  signal: AbortSignal;
}): Promise<AddedAlbumsResult> {
  const albums = await store.listAddedAlbums(await position.read(), ADDED_ALBUMS_PER_RUN);
  const last = albums.at(-1);
  if (last === undefined) return 'done';
  const albumIds = albums.map(({ id }) => id);

  const backfill = await runMusicReleaseGroupBackfill(store, provider, { signal, albumIds });
  logger.info(backfill, 'Music release-group backfill of new albums completed');
  if (backfill.albumsMatched > 0 && !signal.aborted) await onAlbumsMatched();
  const summary = await runMusicMetadataRefresh(store, provider, { signal, albumIds });
  logger.info(summary, 'Music metadata refresh of new albums completed');

  if (signal.aborted) return 'interrupted';
  // Three failures in a row never come up when there are only one or two albums,
  // but an album that alone gets no answer must not hold up the others for good.
  const asked = [backfill, summary].filter(({ albumsScanned }) => albumsScanned > 0);
  const isUnanswered =
    asked.some(({ endedReason }) => endedReason !== undefined) ||
    (asked.length > 0 && asked.every(({ unansweredReason }) => unansweredReason !== undefined));
  if (isUnanswered) return 'unanswered';

  await position.save(last);
  return albums.length === ADDED_ALBUMS_PER_RUN ? 'more' : 'done';
}
