import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createMusicLibraryStore } from './store.js';

/** A driver that records each query and answers with no rows. */
function recordingDb() {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

/**
 * The track-level has-file rule as drizzle renders it (#638) — with the
 * gone mark of the track's library file (#639 review). The rule string is
 * the pin: a surface that regresses to a bare "file_path is not null"
 * loses it, and a track whose file the scanner marked gone (#637) counts
 * as there again.
 */
const TRACK_HAS_FILE =
  '"music_tracks"."media_item_id" is not null or ("music_tracks"."file_path" is not null ' +
  'and not (exists (select 1 from library_files lf where lf.id = "music_tracks"."library_file_id" ' +
  'and lf.gone_at is not null)))';

describe('music library store — the track has-file rule (#639 review)', () => {
  it('counts an album’s tracks with the rule, gone mark included', async () => {
    const { db, queries } = recordingDb();
    await createMusicLibraryStore(db).listAlbums();

    expect(queries).toHaveLength(1);
    // tracksWithFile is the count subquery over the rule — a track whose
    // library file the scanner marked gone is not counted as there. The
    // pin is the subquery's whole condition, so a regression to a bare
    // "file_path is not null" fails here, not only in the rule's own test.
    expect(queries[0]?.sql).toContain(
      '("music_tracks"."album_id" = "music_albums"."id" and (' + TRACK_HAS_FILE + '))',
    );
  });

  it('offers upgrade candidates only for tracks the rule says have a file', async () => {
    const { db, queries } = recordingDb();
    await createMusicLibraryStore(db).listUpgradeCandidateTracks();

    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain(TRACK_HAS_FILE);
  });
});