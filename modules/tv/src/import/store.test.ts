import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createTvImportStore } from './store.js';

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

describe('tv import store', () => {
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
describe('tv import store — the link write’s path-or-grade guard (#639 review)', () => {
  const QUALITY_1080P = { resolution: '1080p', source: 'web', gradedFrom: 'filename' } as const;

  it('refreshes the file slot while the row’s path or grade differs', async () => {
    const { db, queries } = fakeDb([[['episode-1']]]);
    const written = await createTvImportStore(db).linkEpisodeFile({
      seasonId: 'season-1',
      episodeNumber: '2',
      filePath: '/library/Show/Season 01/Show - S01E02 [1080p][web].mkv',
      quality: QUALITY_1080P,
      libraryFileId: 'lf-1',
      addedAt: ADDED,
    });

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
    // The grade rides as its graded JSON text; the add date keeps its
    // first-link coalesce (#639).
    expect(queries[0]?.params).toContain(JSON.stringify(QUALITY_1080P));
    expect(sql).toContain('coalesce("tv_episodes"."added_at"');
  });
});
