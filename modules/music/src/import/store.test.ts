import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createMusicImportStore } from './store.js';

/** A driver that records each query and answers them with `answers` in turn. */
function fakeDb(answers: unknown[][][] = []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: answers[queries.length - 1] ?? [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

const ADDED = new Date('2026-12-20T10:00:00.000Z');

describe('music import store — linkAlbumMediaItem (#638)', () => {
  it('writes the link and its add date on an unlinked album', async () => {
    const { db, queries } = fakeDb([[['album-1']]]);
    expect(await createMusicImportStore(db).linkAlbumMediaItem('album-1', 'item-1', ADDED)).toBe(
      true,
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('"media_item_id" is null');
    expect(queries[0]?.params).toEqual(['item-1', ADDED.toISOString(), 'album-1']);
  });

  it('refreshes the add date of an album already linked to the item', async () => {
    const { db, queries } = fakeDb();
    // Not a new link, so it must not count as one.
    expect(await createMusicImportStore(db).linkAlbumMediaItem('album-1', 'item-1', ADDED)).toBe(
      false,
    );
    expect(queries).toHaveLength(2);
    const refresh = queries[1];
    expect(refresh?.sql).toMatch(/^update "music_albums" set "added_at" = \$1 where/);
    // Only for this item: an album linked to another one keeps its date.
    expect(refresh?.sql).toContain('"music_albums"."media_item_id" = $3');
    expect(refresh?.sql).toContain('"music_albums"."added_at" is distinct from $4');
    expect(refresh?.params).toEqual([
      ADDED.toISOString(),
      'album-1',
      'item-1',
      ADDED.toISOString(),
    ]);
  });
});

describe('music import store — the track file-slot guard (#639)', () => {
  const trackWrite = {
    albumId: 'album-1',
    discNumber: 1,
    trackNumber: 2,
    title: 'Taxman',
    durationMs: null,
    quality: null,
    mediaItemId: 'mi-1',
    filePath: '/library/music/The Beatles/Revolver/02 - Taxman.mp3',
  };

  it('keeps a linked row out of the conflict refresh and moves its link separately', async () => {
    const { db, queries } = fakeDb();
    await createMusicImportStore(db).upsertTrack(trackWrite);

    expect(queries).toHaveLength(2);
    const [upsert, linked] = queries;
    // The conflict refresh writes the whole file slot — but only while the
    // row carries no library file: a row an import linked keeps its path
    // and grade, which belong to the file.
    expect(upsert?.sql).toContain('on conflict');
    expect(upsert?.sql).toContain('"file_path"');
    expect(upsert?.sql).toContain('"quality"');
    expect(upsert?.sql).toContain('"library_file_id" is null');
    // The follow-up moves the media-server facts of a linked row only.
    expect(linked?.sql).toMatch(/^update "music_tracks" set/);
    expect(linked?.sql).toContain('"title"');
    expect(linked?.sql).toContain('"duration_ms"');
    expect(linked?.sql).toContain('"media_item_id"');
    expect(linked?.sql).toContain('"library_file_id" is not null');
    expect(linked?.sql).not.toContain('"file_path"');
    expect(linked?.sql).not.toContain('"quality"');
  });

  it('never deletes a linked row as stale', async () => {
    const { db, queries } = fakeDb([[['album-1']]]);
    const removed = await createMusicImportStore(db).deleteStaleTracksForItem(
      'mi-1',
      'album-1',
      1,
      2,
    );

    expect(removed).toEqual(['album-1']);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toMatch(/^delete from "music_tracks"/);
    expect(queries[0]?.sql).toContain('"media_item_id" = $1');
    // A row the import linked owns its recorded file — the stale pass
    // deleting it would undo the import.
    expect(queries[0]?.sql).toContain('"library_file_id" is null');
    expect(queries[0]?.sql).toContain('IS DISTINCT FROM');
    expect(queries[0]?.params).toEqual(['mi-1', 'album-1', 1, 2]);
  });
});

describe('music import store — the link write’s path-or-grade guard (#639 review)', () => {
  const QUALITY_FLAC = { format: 'flac', bitrateKbps: null, gradedFrom: 'filename' } as const;
  const TRACK_WRITE = {
    albumId: 'album-1',
    discNumber: 1,
    trackNumber: 2,
    title: 'Taxman',
    quality: QUALITY_FLAC,
    libraryFileId: 'lf-1',
    filePath: '/library/music/The Beatles/Revolver/02 - Taxman.flac',
  };

  it('refreshes a tuple row while its path or grade differs', async () => {
    const { db, queries } = fakeDb([[['track-1']]]);
    const written = await createMusicImportStore(db).linkTrackFile(TRACK_WRITE);

    expect(written).toBe(true);
    expect(queries).toHaveLength(1);
    const sql = queries[0]?.sql ?? '';
    expect(sql).toContain('on conflict');
    // A re-download of the same path lands on the same library_files row
    // (#639 review): the conflict's WHERE must not skip the write on the
    // file link alone — the path and the grade carry their own
    // comparisons, so the re-imported file's grade replaces the old one.
    expect(sql).toContain('"library_file_id" is distinct from');
    expect(sql).toContain('"file_path" is distinct from');
    expect(sql).toContain('"quality" is distinct from');
    expect(queries[0]?.params).toContain(JSON.stringify(QUALITY_FLAC));
  });

  it('refreshes a file-linked row while its path or grade differs', async () => {
    // No track number: the select finds the row that carries the file,
    // and the update answers with the row it wrote.
    const { db, queries } = fakeDb([[['track-1']], [['track-1']]]);
    const written = await createMusicImportStore(db).linkTrackFile({
      ...TRACK_WRITE,
      trackNumber: null,
    });

    expect(written).toBe(true);
    expect(queries).toHaveLength(2);
    const [, update] = queries;
    expect(update?.sql).toMatch(/^update "music_tracks" set/);
    expect(update?.sql).toContain('"file_path" is distinct from');
    expect(update?.sql).toContain('"quality" is distinct from');
    // The file link is the row's key already — it is not rewritten.
    expect(update?.sql).not.toContain('set "library_file_id"');
  });

  it('leaves a file-linked row alone when path and grade are the same', async () => {
    // The update's WHERE finds nothing to change: the fake answers the
    // returning with no rows, and the call reports no write (#639).
    const { db, queries } = fakeDb([[['track-1']], []]);
    const written = await createMusicImportStore(db).linkTrackFile({
      ...TRACK_WRITE,
      trackNumber: null,
    });

    expect(written).toBe(false);
    expect(queries).toHaveLength(2);
  });
});
