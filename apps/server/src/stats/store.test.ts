import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createStatsStore, type StatsModuleRows } from './store.js';

/**
 * The stats engine's SQL is checked here with a recording driver, the same
 * seam every other store uses: no live Postgres, just the generated SQL and
 * its parameters. moduleStats issues its queries in a fixed order — the
 * state/monitored/title bundle, then the five chart and pipeline queries —
 * so the fake answers them one row-set at a time in that order.
 */
const EMPTY_ROWS: StatsModuleRows = {
  counts: { have: 0, missing: 0, monitored: 0, titles: 0, unmatched: 0, titlesWithoutYear: 0 },
  months: [],
  decades: [],
  quality: [],
  grabs: [],
  imports: [],
};

function recordingDb(rowSets: unknown[][][] = []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let next = 0;
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params: [...params] });
      return { rows: rowSets[next++] ?? [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

const NOW = new Date('2026-12-25T12:00:00Z');
const WINDOW_START = new Date('2026-11-25T12:00:00Z');
const MONTH_START = new Date('2026-07-01T00:00:00Z');

/** Runs moduleStats against eight canned row-sets and returns the queries. */
async function run(moduleId: 'tv' | 'movies' | 'music' | 'books') {
  const { db, queries } = recordingDb();
  const rows = await createStatsStore(db).moduleStats(moduleId, NOW, WINDOW_START, MONTH_START);
  expect(rows).toEqual({ ...EMPTY_ROWS });
  return queries;
}

function sqlOf(queries: Array<{ sql: string }>, index: number): string {
  // eslint-disable-next-line security/detect-object-injection -- fixed test-fixture query list indexed by query number
  return queries[index]?.sql ?? '';
}

describe('stats store — module predicates (#510)', () => {
  it('TV uses the TV page rule: monitored, aired, outside season 0, no file', async () => {
    const queries = await run('tv');
    const state = sqlOf(queries, 0);
    // The air-date bound rides as a parameter, never inlined text.
    expect(state).toContain('count(*) filter (where e.air_date <');
    expect(state).toContain('e.monitored and s.season_number <> 0');
    expect(state).toContain('e.media_item_id is null and e.file_path is null');
    expect(state).toContain('(e.media_item_id is not null or e.file_path is not null)');
    expect(queries[0]?.params[0]).toEqual(NOW.toISOString());
    expect(sqlOf(queries, 0)).toContain('join tv_seasons');
    expect(sqlOf(queries, 0)).toContain('join tv_series');
  });

  it('movies use the page/sweep rule: monitored, no file, no media item', async () => {
    const queries = await run('movies');
    const state = sqlOf(queries, 0);
    expect(state).toContain('m.monitored and m.file_path is null and m.media_item_id is null');
    expect(state).toContain('(m.file_path is not null or m.media_item_id is not null)');
    // No air-date bound: movies have no aired rule.
    expect(state).not.toContain('air_date');
  });

  it('music uses the wanted sweep rule at track level, cooldown left out', async () => {
    const queries = await run('music');
    const state = sqlOf(queries, 0);
    expect(state).toContain('join music_artists');
    expect(state).toContain('a.monitored and al.monitored and al.media_item_id is null');
    expect(state).toContain('not exists (select 1 from music_tracks t where t.album_id = al.id)');
    expect(state).toContain('t.album_id = al.id and t.file_path is null');
    // The sweep's search cooldown is not part of the statistics (#510).
    expect(state).not.toContain('last_wanted_search_at');
  });

  it('counts a media-server-linked album as had, not only as not missing', async () => {
    const [state] = await run('music');
    const have = state?.sql.split('count(*) filter')[1];
    expect(have).toMatch(
      /a\.monitored and al\.monitored\s+and \(al\.media_item_id is not null\s+or \(exists/,
    );
    expect(have).not.toContain('al.media_item_id is null');
  });

  it('books use the wanted sweep rule at edition level, cooldown left out', async () => {
    const queries = await run('books');
    const state = sqlOf(queries, 0);
    expect(state).toContain('join book_authors');
    expect(state).toContain('ed.book_id = b.id and ed.file_path is not null');
    expect(state).toContain('ed.book_id = b.id and ed.media_item_id is not null');
    expect(state).not.toContain('last_wanted_search_at');
  });

  it('counts titles, unmatched rows and year-less titles on the library unit', async () => {
    const queries = await run('tv');
    const titles = sqlOf(queries, 2);
    expect(titles).toContain('from tv_series sr');
    expect(titles).toContain('e2.file_path is not null or e2.media_item_id is not null');
    expect(titles).toContain('tmdb_id is null');
    expect(titles).toContain("extract(year from sr.first_aired_at at time zone 'UTC') is null");
    const music = await run('music');
    expect(sqlOf(music, 2)).toContain('release_mbid is null');
    expect(sqlOf(music, 2)).toContain('al.year is null');
  });
});

describe('stats store — chart queries', () => {
  it('buckets added titles by UTC month with the #510 added-date rule', async () => {
    const queries = await run('tv');
    const months = sqlOf(queries, 3);
    expect(months).toContain("to_char(");
    expect(months).toContain("at time zone 'UTC', 'YYYY-MM'");
    // Earliest linked episode item, else the row's own created_at.
    expect(months).toContain('select min(mi.added_at)');
    expect(months).toContain('sr.created_at');
    expect(months).toContain('"added" >=');
    expect(queries[3]?.params).toContain(MONTH_START.toISOString());
  });

  it('groups release years by decade, TV reading the first-aired date', async () => {
    const queries = await run('tv');
    const decades = sqlOf(queries, 4);
    expect(decades).toContain('floor(');
    expect(decades).toContain('* 10');
    expect(decades).toContain("extract(year from sr.first_aired_at at time zone 'UTC')");
    const movies = await run('movies');
    expect(sqlOf(movies, 4)).toContain('floor(m.year / 10)');
  });

  it('groups quality slots over the file-bearing rows of each unit', async () => {
    const queries = await run('tv');
    expect(sqlOf(queries, 5)).toContain('from tv_episodes e');
    expect(sqlOf(queries, 5)).toContain('group by quality');
    const music = await run('music');
    // Music grades on tracks: albums never carry a grade (#510).
    expect(sqlOf(music, 5)).toContain('from music_tracks t');
  });
});

describe('stats store — pipeline queries', () => {
  it('sums grab bytes and counts per status inside the window', async () => {
    const queries = await run('tv');
    const grabs = sqlOf(queries, 6);
    expect(grabs).toContain('from download_grabs');
    expect(grabs).toContain('module_id =');
    expect(grabs).toContain('created_at >=');
    expect(grabs).toContain('coalesce(sum(size), 0)');
    expect(grabs).toContain('count(*) filter (where size is null)');
    expect(queries[6]?.params).toEqual(['tv', WINDOW_START.toISOString()]);
    const imports = sqlOf(queries, 7);
    expect(imports).toContain('from download_imports');
    expect(imports).toContain('coalesce(sum(files_imported), 0)');
    expect(queries[7]?.params).toEqual(['tv', WINDOW_START.toISOString()]);
  });

  it('answers unattributed imports with the no-module branch only', async () => {
    const { db, queries } = recordingDb([[]]);
    const rows = await createStatsStore(db).unattributedImports(WINDOW_START);
    expect(rows).toEqual([]);
    expect(queries[0]?.sql).toContain('module_id is null');
    expect(queries[0]?.sql).toContain('created_at >=');
    expect(queries[0]?.params).toEqual([WINDOW_START.toISOString()]);
  });
});

describe('stats store — libraries', () => {
  it('reads every library sync freshness, ordered by name', async () => {
    const lastSync = new Date('2026-12-20T08:00:00Z');
    // The pg-proxy seam maps result rows positionally, in select order.
    const { db } = recordingDb([[['Movies', 'movies', lastSync, 3]]]);
    const rows = await createStatsStore(db).libraries();
    expect(rows).toEqual([
      { name: 'Movies', moduleId: 'movies', lastSyncAt: lastSync, itemCount: 3 },
    ]);
  });
});