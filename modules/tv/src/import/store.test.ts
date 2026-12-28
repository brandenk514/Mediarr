import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createTvImportStore, type TvEpisodeWrite } from './store.js';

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

const EPISODE_WRITE: TvEpisodeWrite = {
  seasonId: 'season-1',
  episodeNumber: '2',
  title: 'Show - S01E02',
  mediaItemId: 'mi-1',
  addedAt: ADDED,
  filePath: '/library/Show/Season 01/Show - S01E02.mkv',
  quality: null,
};

describe('tv import store — the episode file-slot guard (#639)', () => {
  it('keeps a linked row out of the conflict refresh and moves its link separately', async () => {
    const { db, queries } = fakeDb();
    await createTvImportStore(db).upsertEpisode(EPISODE_WRITE);

    expect(queries).toHaveLength(2);
    const [upsert, linked] = queries;
    // The conflict refresh writes the whole file slot — but only while the
    // row carries no library file: a row an import linked keeps its path,
    // grade and date, which belong to the file.
    expect(upsert?.sql).toContain('on conflict');
    expect(upsert?.sql).toContain('"file_path"');
    expect(upsert?.sql).toContain('"quality"');
    expect(upsert?.sql).toContain('"added_at"');
    expect(upsert?.sql).toContain('"library_file_id" is null');
    // The typed query's date mapper runs before the driver: the add date
    // reaches the driver as an ISO string (postgres-js rejects Dates).
    expect(upsert?.params).toEqual([
      'season-1',
      '2',
      'Show - S01E02',
      'mi-1',
      ADDED.toISOString(),
      '/library/Show/Season 01/Show - S01E02.mkv',
      null,
      'Show - S01E02',
      'mi-1',
      ADDED.toISOString(),
      '/library/Show/Season 01/Show - S01E02.mkv',
      null,
    ]);
    // The follow-up moves the media-server link of a linked row only.
    expect(linked?.sql).toMatch(/^update "tv_episodes" set/);
    expect(linked?.sql).toContain('"title"');
    expect(linked?.sql).toContain('"media_item_id"');
    expect(linked?.sql).toContain('"library_file_id" is not null');
    expect(linked?.sql).not.toContain('"file_path"');
    expect(linked?.sql).not.toContain('"quality"');
    expect(linked?.sql).not.toContain('"added_at"');
    expect(linked?.params).toEqual(['Show - S01E02', 'mi-1', 'season-1', '2']);
  });

  it('leaves a stored title alone when the item carries none', async () => {
    const { db, queries } = fakeDb();
    await createTvImportStore(db).upsertEpisode({ ...EPISODE_WRITE, title: null });

    // The fill-never-wipe title rule holds in both write paths: the
    // insert's column list always names the column, but neither SET
    // clause may carry a null title over a stored one.
    const upsertSql = queries[0]?.sql ?? '';
    const conflictSet = upsertSql.slice(upsertSql.indexOf('do update set'));
    expect(conflictSet).not.toContain('"title"');
    expect(queries[1]?.sql).not.toContain('"title"');
  });

  it('clears a linked row down to its media-server link only', async () => {
    const { db, queries } = fakeDb();
    await createTvImportStore(db).clearEpisodeFiles(['ep-1', 'ep-2']);

    // One batch, two mutually exclusive statements: the linked rows lose
    // the item link and keep the file; the unlinked rows clear whole.
    expect(queries).toHaveLength(2);
    const [linked, unlinked] = queries;
    expect(linked?.sql).toMatch(/^update "tv_episodes" set "media_item_id" = \$1/);
    expect(linked?.sql).toContain('"library_file_id" is not null');
    expect(linked?.params).toEqual([null, 'ep-1', 'ep-2']);
    expect(unlinked?.sql).toMatch(/^update "tv_episodes" set/);
    expect(unlinked?.sql).toContain('"added_at" = $');
    expect(unlinked?.sql).toContain('"file_path" = $');
    expect(unlinked?.sql).toContain('"quality" = $');
    expect(unlinked?.sql).toContain('"library_file_id" is null');
    expect(unlinked?.params).toEqual([null, null, null, null, 'ep-1', 'ep-2']);
  });

  it('lists every series with a title — the ambiguity rule needs them all', async () => {
    // pg-proxy maps driver rows positionally, in the select's field order.
    const { db, queries } = fakeDb([[['series-1'], ['series-2']]]);
    const matches = await createTvImportStore(db).listSeriesByTitle('Show');

    expect(matches).toEqual([{ id: 'series-1' }, { id: 'series-2' }]);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('from "tv_series"');
    expect(queries[0]?.sql).toContain('"title" = $1');
    // No limit: two same-titled series must both come back, or the link
    // step could not tell an ambiguous title from a lone match.
    expect(queries[0]?.sql).not.toMatch(/limit/i);
    expect(queries[0]?.params).toEqual(['Show']);
  });
});