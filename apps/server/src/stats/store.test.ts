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
 * canonical stores export (#510), and the titles, added-date, decade and
 * quality queries count with each module's has-file condition builder and
 * its added_at column (#638) — so their SQL carries Drizzle's quoted
 * identifiers throughout and joins the tables unaliased; the pipeline
 * queries stay raw fragments.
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
const WEEK_AHEAD = new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000);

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
    // The has-file rule (#638) inverted — the calendar store's builder,
    // with the gone mark of the row's library file (#639 review).
    expect(state).toContain(
      'not ("tv_episodes"."media_item_id" is not null or ("tv_episodes"."file_path" is not null ' +
        'and not (exists (select 1 from library_files lf where lf.id = "tv_episodes"."library_file_id" ' +
        'and lf.gone_at is not null))))',
    );
    expect(state).toContain('from "tv_episodes" inner join "tv_seasons"');
    // The air-date bound rides through the builder column's mapper as an
    // ISO string — the postgres-js driver rejects Date objects.
    expect(queries[0]?.params[0]).toEqual(NOW.toISOString());
  });

  it('movies count with the page/sweep rule: monitored, no file, no media item, released (#519)', async () => {
    const queries = await run('movies');
    const state = sqlOf(queries, 0);
    expect(state).toContain('"movies"."monitored" =');
    // The has-file rule (#638) inverted — the movies module's builder,
    // with the gone mark of the row's library file (#639 review).
    expect(state).toContain(
      'not ("movies"."media_item_id" is not null or ("movies"."file_path" is not null ' +
        'and not (exists (select 1 from library_files lf where lf.id = "movies"."library_file_id" ' +
        'and lf.gone_at is not null))))',
    );
    // "Have" is the population minus the missing rows, so the population
    // leaves out unreleased movies too, unless they already have a file —
    // the has-file builder (#638) or'd with the released rule (#519).
    expect(state).toContain(
      '("movies"."media_item_id" is not null or ("movies"."file_path" is not null ' +
        'and not (exists (select 1 from library_files lf where lf.id = "movies"."library_file_id" ' +
        'and lf.gone_at is not null)))) or ("movies"."digital_release_date" <=',
    );
    // The released rule (#519) rides through the movies module's builder —
    // the availability dates, the cinema+90 window and the year fallback,
    // evaluated against the UTC day as parameters.
    expect(state).toContain('"movies"."digital_release_date" <=');
    expect(state).toContain('"movies"."physical_release_date" <=');
    // The cinema window compares the bare column against today minus the
    // window (#519 review, run against a real Postgres): "date + <untyped
    // parameter>" is ambiguous there, so the SQL never carries the
    // arithmetic and the window length never rides as a parameter.
    expect(state).toContain('"movies"."theatrical_release_date" <=');
    expect(state).not.toContain('"movies"."theatrical_release_date" +');
    expect(state).toContain('"movies"."year" <');
    expect(queries[0]?.params).toContain(NOW.toISOString().slice(0, 10));
    expect(queries[0]?.params).toContain('2026-09-26'); // today minus 90 days.
    expect(queries[0]?.params).not.toContain(90);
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
    // The track-level has-file rule (#638) inverted — the music module's
    // builder, with the gone mark of the track's library file (#639
    // review): a track whose file the scanner marked gone leaves the
    // album missing to the sweep again.
    expect(state).toContain(
      '"music_tracks"."album_id" = "music_albums"."id" and not ("music_tracks"."media_item_id" ' +
        'is not null or ("music_tracks"."file_path" is not null and not (exists (select 1 from ' +
        'library_files lf where lf.id = "music_tracks"."library_file_id" and lf.gone_at is not null))))',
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
    // One edition-level EXISTS with the has-file rule (#638) inside — the
    // two old slot-specific EXISTS collapsed into one.
    expect(state).toContain(
      '"book_editions"."book_id" = "book_books"."id" and ("book_editions"."media_item_id" is not null ' +
        'or ("book_editions"."file_path" is not null and not (exists (select 1 from library_files lf ' +
        'where lf.id = "book_editions"."library_file_id" and lf.gone_at is not null)))))',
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
    // Unaliased (#638): the builders reference the tables by their real
    // names, and the titles condition is the module's has-file builder.
    expect(titles).toContain('from tv_series');
    expect(titles).toContain(
      '"tv_episodes"."media_item_id" is not null or ("tv_episodes"."file_path" is not null ' +
        'and not (exists (select 1 from library_files lf where lf.id = "tv_episodes"."library_file_id" ' +
        'and lf.gone_at is not null)))',
    );
    expect(titles).toContain('tmdb_id is null');
    expect(titles).toContain(
      "extract(year from tv_series.first_aired_at at time zone 'UTC') is null",
    );
    const music = await run('music');
    // The album-level has-file rule (#638): the album's own link or a
    // track's file.
    expect(sqlOf(music, 2)).toContain('"music_albums"."media_item_id" is not null');
    expect(sqlOf(music, 2)).toContain('music_albums.year is null');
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
  it('buckets added titles by UTC month with the #638 added-date rule', async () => {
    const queries = await run('tv');
    const months = sqlOf(queries, 3);
    expect(months).toContain('to_char(');
    expect(months).toContain("at time zone 'UTC', 'YYYY-MM'");
    // The earliest episode's date copied at link time (#638), else the
    // row's own created_at — read off the module's own columns, not the
    // media server's items.
    expect(months).toContain('select min("tv_episodes"."added_at")');
    expect(months).toContain('"tv_series"."created_at"');
    expect(months).toContain('"added" >=');
    expect(queries[3]?.params).toContain(MONTH_START.toISOString());
  });

  it('groups release years by decade, TV reading the first-aired date', async () => {
    const queries = await run('tv');
    const decades = sqlOf(queries, 4);
    expect(decades).toContain('floor(');
    expect(decades).toContain('* 10');
    expect(decades).toContain("extract(year from tv_series.first_aired_at at time zone 'UTC')");
    const movies = await run('movies');
    expect(sqlOf(movies, 4)).toContain('floor(movies.year / 10)');
  });

  it('keeps the decade chart and the year-less count inside the library (#628 review)', async () => {
    const movies = await run('movies');
    const decades = sqlOf(movies, 4);
    // Wanted movies with no file are not titles in the library; counting
    // them made the decades add up past the library — 48 bars over 29
    // titles on the owner's seeded library.
    // The has-file rule (#638) is the movies module's builder.
    expect(decades).toContain(
      '("movies"."media_item_id" is not null or ("movies"."file_path" is not null ' +
        'and not (exists (select 1 from library_files lf where lf.id = "movies"."library_file_id" ' +
        'and lf.gone_at is not null))))',
    );
    expect(decades).toContain('movies.year is not null');
    // titlesWithoutYear is the decade chart's complement and counts the
    // same population.
    const titles = sqlOf(movies, 2);
    expect(titles).toContain(
      'count(*) filter (where (("movies"."media_item_id" is not null ' +
        'or ("movies"."file_path" is not null and not (exists (select 1 from library_files lf ' +
        'where lf.id = "movies"."library_file_id" and lf.gone_at is not null))))) ' +
        'and (movies.year is null))',
    );
  });

  it('groups quality slots over the file-bearing rows of each unit', async () => {
    const queries = await run('tv');
    expect(sqlOf(queries, 5)).toContain('from tv_episodes');
    // The has-file rule (#638) is the module's builder, not a copy.
    expect(sqlOf(queries, 5)).toContain(
      '"tv_episodes"."media_item_id" is not null or ("tv_episodes"."file_path" is not null ' +
        'and not (exists (select 1 from library_files lf where lf.id = "tv_episodes"."library_file_id" ' +
        'and lf.gone_at is not null)))',
    );
    expect(sqlOf(queries, 5)).toContain('group by quality');
    const music = await run('music');
    // Music grades on tracks: albums never carry a grade (#510).
    expect(sqlOf(music, 5)).toContain('from music_tracks');
    expect(sqlOf(music, 5)).toContain(
      '"music_tracks"."media_item_id" is not null or ("music_tracks"."file_path" is not null ' +
        'and not (exists (select 1 from library_files lf where lf.id = "music_tracks"."library_file_id" ' +
        'and lf.gone_at is not null)))',
    );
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

describe('stats store — module details (#262)', () => {
  it('TV counts its hierarchy, the airing window and the per-series completion', async () => {
    const { db, queries } = recordingDb([
      [[3]], // series count
      [[9]], // seasons count
      [[120]], // episodes count
      [[7]], // airing-soon count
      [['s1', 'Series A', 30, 4]], // per-series: population 30, missing 4
    ]);
    const detail = await createStatsStore(db).moduleDetail('tv', NOW);
    expect(detail).toEqual({
      moduleId: 'tv',
      series: 3,
      seasons: 9,
      episodes: 120,
      episodesAiringInNext7Days: 7,
      perSeriesCompletion: [{ seriesId: 's1', seriesTitle: 'Series A', have: 26, missing: 4 }],
    });
    // The hierarchy figures are whole-table counts.
    expect(sqlOf(queries, 0)).toContain('count(*)');
    expect(sqlOf(queries, 0)).toContain('tv_series');
    expect(sqlOf(queries, 1)).toContain('tv_seasons');
    expect(sqlOf(queries, 2)).toContain('tv_episodes');
    // The airing window: monitored, air date from now up to (not
    // including) seven days ahead; the bounds ride as ISO strings like
    // the state query's.
    const airing = sqlOf(queries, 3);
    expect(airing).toContain('"tv_episodes"."monitored" =');
    expect(airing).toContain('"tv_episodes"."air_date" >=');
    expect(airing).toContain('"tv_episodes"."air_date" <');
    expect(queries[3]?.params).toContain(NOW.toISOString());
    expect(queries[3]?.params).toContain(WEEK_AHEAD.toISOString());
    // The completion list counts with the calendar store's exported
    // builders — the same rules the state query uses (#510) — over left
    // joins, so series with nothing tracked stay at 0/0.
    const completion = sqlOf(queries, 4);
    expect(completion).toContain('left join "tv_seasons"');
    expect(completion).toContain('left join "tv_episodes"');
    expect(completion).toContain('count(*) filter');
    expect(completion).toContain('"tv_episodes"."air_date" <');
    expect(completion).toContain('group by');
    expect(completion).toContain('order by');
  });

  it('movies count their rows, collections and monitored collections', async () => {
    const { db, queries } = recordingDb([[[4]], [[2]], [[1]]]);
    const detail = await createStatsStore(db).moduleDetail('movies', NOW);
    expect(detail).toEqual({
      moduleId: 'movies',
      movies: 4,
      collections: 2,
      monitoredCollections: 1,
    });
    expect(sqlOf(queries, 1)).toContain('movie_collections');
    // The monitored figure filters on the collection's own flag.
    expect(sqlOf(queries, 2)).toContain('monitored');
  });

  it('music counts its hierarchy and sums the track durations', async () => {
    const { db, queries } = recordingDb([[[5]], [[7]], [[80]], [['360000']]]);
    const detail = await createStatsStore(db).moduleDetail('music', NOW);
    expect(detail).toEqual({
      moduleId: 'music',
      artists: 5,
      albums: 7,
      tracks: 80,
      playtimeMs: 360000,
    });
    expect(sqlOf(queries, 3)).toContain('coalesce(sum(duration_ms), 0)');
    expect(sqlOf(queries, 3)).toContain('music_tracks');
  });

  it('books count their hierarchy and the file-less books', async () => {
    const { db, queries } = recordingDb([[[2]], [[6]], [[9]], [[2]]]);
    const detail = await createStatsStore(db).moduleDetail('books', NOW);
    expect(detail).toEqual({
      moduleId: 'books',
      authors: 2,
      books: 6,
      editions: 9,
      booksWithoutFiles: 2,
    });
    const withoutFiles = sqlOf(queries, 3);
    expect(withoutFiles).toContain('not exists');
    // The has-file rule (#638) inverted — the sweep's edition-level EXISTS.
    expect(withoutFiles).toContain(
      '"book_editions"."media_item_id" is not null or ("book_editions"."file_path" is not null ' +
        'and not (exists (select 1 from library_files lf where lf.id = "book_editions"."library_file_id" ' +
        'and lf.gone_at is not null)))',
    );
  });

  it('normalizes count and sum strings at the boundary', async () => {
    // count(*) and bigint sums arrive as strings from some drivers.
    const { db } = recordingDb([[['4']], [['2']], [['1']]]);
    const detail = await createStatsStore(db).moduleDetail('movies', NOW);
    expect(detail).toEqual({
      moduleId: 'movies',
      movies: 4,
      collections: 2,
      monitoredCollections: 1,
    });
  });
});

describe('stats store — daily snapshot (#263)', () => {
  const DAY_START = new Date('2026-12-25T00:00:00Z');
  const DAY_END = new Date('2026-12-26T00:00:00Z');

  it('upserts the day row with the live state rules and the day-windowed figures', async () => {
    const { db, queries } = recordingDb([
      [[7, 2]], // state: tracked population 7, missing 2
      [[9]], // monitored
      [[11]], // titles in the library
      [['1300', 4]], // grabbed window: bytes, unknown-size count
      [[6]], // titles added within the day
    ]);
    await createStatsStore(db).recordDailySnapshot('tv', NOW, DAY_START, DAY_END);
    expect(queries).toHaveLength(6);
    // The state query is the live stats' one — the calendar store's
    // exported builders — so a rollup row and the endpoint can never
    // disagree (#510).
    expect(sqlOf(queries, 0)).toContain('"tv_episodes"."air_date" <');
    expect(sqlOf(queries, 0)).toContain('"tv_episodes"."monitored" =');
    // The grabbed window: failed grabs out entirely, and the bounds ride
    // as ISO strings — the postgres-js driver rejects Date objects in
    // raw fragments.
    const grabs = sqlOf(queries, 3);
    expect(grabs).toContain('download_grabs');
    expect(grabs).toContain("status <> 'failed'");
    expect(grabs).toContain('created_at >=');
    expect(grabs).toContain('created_at <');
    expect(queries[3]?.params).toEqual(['tv', DAY_START.toISOString(), DAY_END.toISOString()]);
    // The titles-added figure counts the same added-date rule as the
    // monthly chart — the earliest episode's date copied at link time
    // (#638), else the row's own created_at — windowed to the day.
    const added = sqlOf(queries, 4);
    expect(added).toContain('select min("tv_episodes"."added_at")');
    expect(added).toContain('"tv_series"."created_at"');
    expect(added).toContain('"added" >=');
    expect(added).toContain('"added" <');
    expect(queries[4]?.params).toEqual([DAY_START.toISOString(), DAY_END.toISOString()]);
    // The upsert replaces the row on the unique (module, day) key — the
    // rerun idempotence of the snapshot job.
    const upsert = sqlOf(queries, 5);
    expect(upsert).toContain('insert into "library_stats_daily"');
    expect(upsert).toContain('on conflict');
    // Have is the population minus the missing rows, and every figure
    // lands as a parameter in column order.
    expect(queries[5]?.params).toEqual([
      'tv',
      '2026-12-25',
      11, // titles
      7, // total_items — the tracked population
      5, // have_file — 7 − 2
      2, // missing
      9, // monitored
      0, // playtime — music only
      1300, // grabbed_bytes
      4, // grabbed_unknown_size
      6, // titles_added
    ]);
  });

  it('records music playtime — and only music does', async () => {
    const { db, queries } = recordingDb([
      [[1, 0]], // state
      [[2]], // monitored
      [[3]], // titles
      [['360000']], // playtime sum
      [['0', 0]], // grabbed window
      [[0]], // titles added
    ]);
    await createStatsStore(db).recordDailySnapshot('music', NOW, DAY_START, DAY_END);
    expect(queries).toHaveLength(7);
    expect(sqlOf(queries, 3)).toContain('coalesce(sum(duration_ms), 0)');
    expect(sqlOf(queries, 3)).toContain('music_tracks');
    // The playtime figure reaches the insert in column order.
    expect(queries[6]?.params).toContain(360000);
  });

  it('completes a closed day’s grabbed figures without touching the other columns', async () => {
    const { db, queries } = recordingDb([[['2500', 3]]]);
    await createStatsStore(db).completeDailyGrabs('music', DAY_START, DAY_END);
    expect(queries).toHaveLength(2);
    expect(sqlOf(queries, 0)).toContain("status <> 'failed'");
    const update = sqlOf(queries, 1);
    expect(update).toContain('update "library_stats_daily"');
    expect(update).toContain('"grabbed_bytes" =');
    expect(update).toContain('"grabbed_unknown_size" =');
    // The where pins the module and the day. A day the job never ran
    // matches no row — and none is invented: history drops missing days
    // rather than sending zeros.
    expect(queries[1]?.params).toEqual([2500, 3, 'music', '2026-12-25']);
  });
});

describe('stats store — history read (#263)', () => {
  it('reads the scope’s rows oldest-day-first, windowed when asked', async () => {
    // The pg-proxy seam maps result rows positionally, in select order.
    const { db, queries } = recordingDb([
      [
        ['tv', '2026-12-24', 10, 32, 27, 5, 32, 0, 1500, 2, 3],
        ['movies', '2026-12-25', 29, 29, 20, 9, 29, 0, 900, 0, 4],
      ],
    ]);
    const rows = await createStatsStore(db).historyRows(['tv', 'movies'], '2026-12-20');
    expect(rows).toEqual([
      {
        moduleId: 'tv',
        day: '2026-12-24',
        titles: 10,
        totalItems: 32,
        haveFile: 27,
        missing: 5,
        monitored: 32,
        playtimeMs: 0,
        grabbedBytes: 1500,
        grabbedUnknownSize: 2,
        titlesAdded: 3,
      },
      {
        moduleId: 'movies',
        day: '2026-12-25',
        titles: 29,
        totalItems: 29,
        haveFile: 20,
        missing: 9,
        monitored: 29,
        playtimeMs: 0,
        grabbedBytes: 900,
        grabbedUnknownSize: 0,
        titlesAdded: 4,
      },
    ]);
    const query = sqlOf(queries, 0);
    expect(query).toContain('from "library_stats_daily"');
    expect(query).toContain('"day" >=');
    // Oldest day first; the module id breaks ties across requests.
    expect(query).toContain('order by');
    expect(query).toContain('asc');
    expect(queries[0]?.params).toEqual(['tv', 'movies', '2026-12-20']);
  });

  it('reads every recorded day without a window', async () => {
    const { db, queries } = recordingDb([]);
    const rows = await createStatsStore(db).historyRows(['tv'], null);
    expect(rows).toEqual([]);
    expect(sqlOf(queries, 0)).not.toContain('>=');
    expect(queries[0]?.params).toEqual(['tv']);
  });

  it('reports the scope’s first recorded day, null until one exists', async () => {
    const { db, queries } = recordingDb([[['2026-12-20']]]);
    const day = await createStatsStore(db).firstRecordedDay(['tv', 'movies']);
    expect(day).toBe('2026-12-20');
    expect(sqlOf(queries, 0)).toContain('min(day)');
    expect(queries[0]?.params).toEqual(['tv', 'movies']);
    // Nothing recorded yet — the page says nothing yet either.
    const empty = recordingDb();
    expect(await createStatsStore(empty.db).firstRecordedDay(['tv'])).toBeNull();
  });

  it('answers one module’s latest recorded day strictly before a bound (#263 review)', async () => {
    const { db, queries } = recordingDb([[['2026-12-23']]]);
    const day = await createStatsStore(db).latestRecordedDay('tv', '2026-12-26');
    expect(day).toBe('2026-12-23');
    expect(sqlOf(queries, 0)).toContain('max(day)');
    expect(sqlOf(queries, 0)).toContain('from "library_stats_daily"');
    // The module and the strict day bound pin the query — today's row,
    // recorded by the same run, stays outside it.
    expect(sqlOf(queries, 0)).toContain('"module" =');
    expect(sqlOf(queries, 0)).toContain('"day" <');
    expect(queries[0]?.params).toEqual(['tv', '2026-12-26']);
    // Nothing recorded before the bound — a fresh install's first run
    // completes nothing rather than inventing a window.
    const empty = recordingDb();
    expect(await createStatsStore(empty.db).latestRecordedDay('tv', '2026-12-26')).toBeNull();
  });
});