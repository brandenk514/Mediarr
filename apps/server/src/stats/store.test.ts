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
 *
 * The have/missing state query counts with the condition builders the
 * canonical stores export (#510), so its SQL carries Drizzle's quoted
 * identifiers; the chart, pipeline and title queries stay raw fragments.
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
  it('TV counts with the calendar store rule: aired, monitored, outside season 0, no file', async () => {
    const queries = await run('tv');
    const state = sqlOf(queries, 0);
    // The rule is the TV calendar store's exported builder — the same one
    // the page's missing list counts with — not a copy (#510, #628 review).
    expect(state).toContain('"tv_episodes"."air_date" <');
    expect(state).toContain('"tv_episodes"."monitored" =');
    expect(state).toContain('"tv_seasons"."season_number" <>');
    expect(state).toContain(
      '"tv_episodes"."media_item_id" is null and "tv_episodes"."file_path" is null',
    );
    expect(state).toContain('from "tv_episodes" inner join "tv_seasons"');
    // The air-date bound rides through the builder column's mapper as an
    // ISO string — the postgres-js driver rejects Date objects.
    expect(queries[0]?.params[0]).toEqual(NOW.toISOString());
  });

  it('movies count with the page/sweep rule: monitored, no file, no media item', async () => {
    const queries = await run('movies');
    const state = sqlOf(queries, 0);
    expect(state).toContain('"movies"."monitored" =');
    expect(state).toContain('"movies"."file_path" is null and "movies"."media_item_id" is null');
    // No air-date bound: movies have no aired rule.
    expect(state).not.toContain('air_date');
  });

  it('music counts with the wanted sweep rule at track level, cooldown left out', async () => {
    const queries = await run('music');
    const state = sqlOf(queries, 0);
    expect(state).toContain('inner join "music_artists"');
    expect(state).toContain('"music_artists"."monitored" =');
    expect(state).toContain('"music_albums"."monitored" =');
    expect(state).toContain('"music_albums"."media_item_id" is null');
    expect(state).toContain(
      'not exists (select "id" from "music_tracks" where "music_tracks"."album_id" = "music_albums"."id")',
    );
    expect(state).toContain(
      '"music_tracks"."album_id" = "music_albums"."id" and "music_tracks"."file_path" is null',
    );
    // The sweep's search cooldown is not part of the statistics (#510).
    expect(state).not.toContain('last_wanted_search_at');
  });

  it('books count with the wanted sweep rule at edition level, cooldown left out', async () => {
    const queries = await run('books');
    const state = sqlOf(queries, 0);
    expect(state).toContain('inner join "book_authors"');
    expect(state).toContain('"book_authors"."monitored" =');
    expect(state).toContain('"book_books"."monitored" =');
    expect(state).toContain(
      '"book_editions"."book_id" = "book_books"."id" and "book_editions"."file_path" is not null',
    );
    expect(state).toContain(
      '"book_editions"."book_id" = "book_books"."id" and "book_editions"."media_item_id" is not null',
    );
    expect(state).not.toContain('last_wanted_search_at');
  });

  it('answers have as the population minus the missing rows (#510)', async () => {
    // The state query answered population 5 and missing 1. A media-server-
    // linked album is one the missing rule — which requires a null link —
    // cannot reach, so it lands in have: 6e80252's rule preserved through
    // the #510 extraction (#628 review: "keep this rule when you do
    // point 5"). The subtraction keeps have + missing exactly the
    // population, so the percent can never pass 100.
    const { db } = recordingDb([[[5, 1]]]);
    const rows = await createStatsStore(db).moduleStats(
      'music',
      NOW,
      WINDOW_START,
      MONTH_START,
    );
    expect(rows.counts.have).toBe(4);
    expect(rows.counts.missing).toBe(1);
  });

  it('counts titles, unmatched rows and year-less titles on the library unit', async () => {
    const queries = await run('tv');
    const titles = sqlOf(queries, 2);
    expect(titles).toContain('from tv_series sr');
    expect(titles).toContain('e2.file_path is not null or e2.media_item_id is not null');
    expect(titles).toContain('tmdb_id is null');
    expect(titles).toContain("extract(year from sr.first_aired_at at time zone 'UTC') is null");
    const music = await run('music');
    expect(sqlOf(music, 2)).toContain('al.year is null');
  });

  it('counts an album unmatched only when it carries neither MusicBrainz key (#628 review)', async () => {
    const music = await run('music');
    const titles = sqlOf(music, 2);
    // No code writes the release MBID; the import and add flows write the
    // release-group MBID. Checking the release MBID alone reported every
    // album as unmatched — 5 of 5 on the owner's seeded library.
    expect(titles).toContain(
      'count(*) filter (where release_mbid is null and release_group_id is null)',
    );
  });
});

describe('stats store — chart queries', () => {
  it('buckets added titles by UTC month with the #510 added-date rule', async () => {
    const queries = await run('tv');
    const months = sqlOf(queries, 3);
    expect(months).toContain('to_char(');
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

  it('keeps the decade chart and the year-less count inside the library (#628 review)', async () => {
    const movies = await run('movies');
    const decades = sqlOf(movies, 4);
    // Wanted movies with no file are not titles in the library; counting
    // them made the decades add up past the library — 48 bars over 29
    // titles on the owner's seeded library.
    expect(decades).toContain('(m.file_path is not null or m.media_item_id is not null)');
    expect(decades).toContain('m.year is not null');
    // titlesWithoutYear is the decade chart's complement and counts the
    // same population.
    const titles = sqlOf(movies, 2);
    expect(titles).toContain(
      'count(*) filter (where ((m.file_path is not null or m.media_item_id is not null)) and (m.year is null))',
    );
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