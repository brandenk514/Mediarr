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
