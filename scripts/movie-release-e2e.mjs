#!/usr/bin/env node
// movie-release-e2e.mjs — repeatable real-environment verification of the
// released rule (#519) and the release-date storage behind it.
//
// Stands up a throwaway Postgres 18 container (the major CI uses), applies
// the repo migrations, then exercises the same stores the server runs and
// asserts, with a row for every case of the rule's case table:
//   - the missing list (createMovieLibraryStore.listMissingMovies /
//     countMissingMovies) picks up exactly the released movies,
//   - the statistics (createStatsStore.moduleStats) count the same rule —
//     the state query rides the canonical missingMovies builder,
//   - the wanted sweep (runMovieWantedSearch over the real wanted/grab/
//     indexer/profile stores) searches exactly the released movies,
//   - a moved release date flips the rule both ways through the real
//     queries (#519 acceptance),
//   - the metadata refresh writes all three release dates — null included
//     — on a successful run, and keeps the stored ones when the provider
//     fails (#519 review: "null is an answer here").
//
// The expected side of every comparison is the rule's JS form
// (movieIsReleased) imported from the built module — the same function the
// unit case table pins — so this run proves the SQL mirror and the query
// consumers agree with it against a real database. The indexer fan-out is
// the only stub: indexerSearch answers no releases (the network boundary,
// unrelated to the rule), and the grab service is a tripwire that must
// never fire. The container is torn down even on failure.
//
// Requires: a running docker daemon and built workspaces (`npm run build`).
// Usage: npm run verify:movie-release

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTAINER = 'mediarr-movie-release-e2e';
// Pinned to the major CI uses — never :latest, so reruns are reproducible.
const IMAGE = 'postgres:18-alpine';
const READY_TIMEOUT_MS = 120_000;
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

let db = null;

function step(message) {
  console.log(`\n== ${message} ==`);
}

function pass(message) {
  console.log(`   PASS: ${message}`);
}

function cleanup() {
  spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' });
  if (db !== null) {
    void db.$client.end().catch(() => undefined);
  }
  db = null;
}

function fail(message) {
  console.error(`\nverify:movie-release: FAILED: ${message}`);
  cleanup();
  process.exit(1);
}

function check(label, condition, detail) {
  if (condition) {
    pass(label);
  } else {
    fail(`${label}${detail === undefined ? '' : ` — ${detail}`}`);
  }
}

function checkEqual(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(label, a === e, `expected ${e}, got ${a}`);
}

/** Sorted id sets as one comparable string, so set checks read cleanly. */
function idSetKey(ids) {
  return [...ids].sort().join(',');
}

// ---------------------------------------------------------------- preflight
step('preflight');
if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  fail('docker daemon not reachable');
}
for (const artifact of [
  'packages/db/dist/index.js',
  'modules/movies/dist/index.js',
  'apps/server/dist/movie-wanted/store.js',
  'apps/server/dist/movie-wanted/search.js',
  'apps/server/dist/stats/store.js',
  'apps/server/dist/quality-profiles/store.js',
  'apps/server/dist/grabs/store.js',
  'apps/server/dist/indexers/store.js',
  'apps/server/dist/db/bootstrap.js',
]) {
  try {
    await access(join(repoRoot, artifact));
  } catch {
    fail(`missing built workspace artifact ${artifact} — run \`npm run build\` first`);
  }
}
spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' });
pass('docker reachable, workspaces built, previous run cleaned');

// Loaded only after the artifact check above, so an unbuilt workspace fails
// with the friendly message instead of a module-resolution stack trace.
const { createDb, runMigrations, schema } = await import('@mediarr/db');
const { eq, isNotNull } = await import('drizzle-orm');
const { allQualities } = await import('@mediarr/shared');
const {
  THEATRICAL_AVAILABILITY_DAYS,
  MovieMetadataError,
  createMovieLibraryStore,
  createMovieRefreshStore,
  movieIsReleased,
  runMovieMetadataRefresh,
  utcToday,
} = await import('@mediarr/module-movies');
const { createMovieWantedStore } = await import('../apps/server/dist/movie-wanted/store.js');
const { runMovieWantedSearch } = await import('../apps/server/dist/movie-wanted/search.js');
const { createStatsStore } = await import('../apps/server/dist/stats/store.js');
const { createQualityProfileStore } = await import('../apps/server/dist/quality-profiles/store.js');
const { createDownloadGrabStore } = await import('../apps/server/dist/grabs/store.js');
const { createIndexerStore } = await import('../apps/server/dist/indexers/store.js');
const { bootstrapDefaultQualityProfile } = await import('../apps/server/dist/db/bootstrap.js');

// ------------------------------------------------------ throwaway Postgres
step(`starting throwaway ${IMAGE} container (${CONTAINER})`);
// Runtime-generated credentials — never a literal (secret-masking pitfall).
const dbPassword = randomBytes(24).toString('hex');
execFileSync(
  'docker',
  [
    'run',
    '-d',
    '--name',
    CONTAINER,
    '-e',
    'POSTGRES_USER=mediarr',
    '-e',
    'POSTGRES_DB=mediarr',
    // '-e' and KEY=*** must be separate argv entries: combined into one
    // argument, docker parses the value with its leading space and the env
    // key ends up as " POSTGRES_PASSWORD", which postgres ignores.
    '-e',
    `POSTGRES_PASSWORD=${dbPassword}`,
    '-p',
    '127.0.0.1::5432',
    IMAGE,
  ],
  { stdio: 'ignore' },
);
const portLine = execFileSync('docker', ['port', CONTAINER, '5432/tcp'], {
  encoding: 'utf8',
}).trim();
const firstPortLine = portLine.split('\n')[0] ?? '';
const dbPort = firstPortLine.slice(firstPortLine.lastIndexOf(':') + 1);
if (!dbPort) {
  fail(`could not read the container's host port (docker port said: ${portLine})`);
}

const deadline = Date.now() + READY_TIMEOUT_MS;
for (;;) {
  const inspected = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', CONTAINER], {
    encoding: 'utf8',
  });
  if (!(inspected.status === 0 && inspected.stdout.trim() === 'true')) {
    const logs = spawnSync('docker', ['logs', '--tail', '20', CONTAINER], { encoding: 'utf8' });
    fail(
      `container exited early:\n${logs.status === 0 ? logs.stdout : '(container logs unavailable)'}`,
    );
  }
  if (
    // Over TCP: the image's init phase runs a temporary server that answers
    // on the socket only and restarts, so the socket says ready too early.
    spawnSync(
      'docker',
      ['exec', CONTAINER, 'pg_isready', '-h', '127.0.0.1', '-U', 'mediarr', '-d', 'mediarr'],
      { stdio: 'ignore' },
    ).status === 0
  ) {
    break;
  }
  if (Date.now() > deadline) {
    fail('Postgres did not become ready in time');
  }
  spawnSync('sleep', ['1']);
}
pass(`Postgres ready on 127.0.0.1:${dbPort}`);

// -------------------------------------------------------------- migrations
step('applying migrations');
db = createDb(`postgres://mediarr:${dbPassword}@127.0.0.1:${dbPort}/mediarr`);
await runMigrations(db);
pass('all migrations applied — including the release-date columns');

// ------------------------------------------------------------- the case set
// One row per case of the rule's case table (release.test.ts), with the
// dates computed against the real UTC day so the boundaries — the cinema
// date exactly 90 days back, tomorrow, the year flip — stay exact whenever
// this script runs. The expected column below is the JS rule itself.
const NOW = new Date();
const TODAY = utcToday(NOW);
const CURRENT_YEAR = Number(TODAY.slice(0, 4));
function dayOffset(days) {
  const parsed = new Date(NOW);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

const CASES = [
  {
    name: 'no date and no year is searched as today',
    row: {},
  },
  {
    name: 'a year-only movie is released once that year is over',
    row: { year: CURRENT_YEAR - 1 },
  },
  {
    name: 'the current year is not over yet',
    row: { year: CURRENT_YEAR },
  },
  {
    name: 'a future year waits for itself',
    row: { year: CURRENT_YEAR + 1 },
  },
  {
    name: `cinema date + ${THEATRICAL_AVAILABILITY_DAYS} days, on the day`,
    row: { theatricalReleaseDate: dayOffset(-THEATRICAL_AVAILABILITY_DAYS) },
  },
  {
    name: 'one day past the window is not yet',
    row: { theatricalReleaseDate: dayOffset(-THEATRICAL_AVAILABILITY_DAYS + 1) },
  },
  {
    name: 'the cinema date outranks an older year',
    row: { theatricalReleaseDate: dayOffset(-THEATRICAL_AVAILABILITY_DAYS), year: 2020 },
  },
  {
    name: 'a future cinema date outranks a passed year',
    row: { theatricalReleaseDate: dayOffset(180), year: 2020 },
  },
  {
    name: 'the digital date alone governs',
    row: { digitalReleaseDate: TODAY },
  },
  {
    name: 'a future digital date waits',
    row: { digitalReleaseDate: dayOffset(1) },
  },
  {
    name: 'the physical date alone governs',
    row: { physicalReleaseDate: TODAY },
  },
  {
    name: 'a future physical date waits',
    row: { physicalReleaseDate: dayOffset(180) },
  },
  {
    name: 'released at the earlier of digital and physical',
    row: { digitalReleaseDate: dayOffset(-200), physicalReleaseDate: dayOffset(-100) },
  },
  {
    name: 'the availability order does not matter',
    row: { digitalReleaseDate: dayOffset(-100), physicalReleaseDate: dayOffset(-200) },
  },
  {
    name: 'both availability dates in the future wait for the earlier',
    row: { digitalReleaseDate: dayOffset(300), physicalReleaseDate: dayOffset(200) },
  },
  {
    name: 'an availability date outranks a cinema date',
    row: { theatricalReleaseDate: dayOffset(-2000), digitalReleaseDate: dayOffset(-25) },
  },
  {
    name: 'a moved-later digital date un-releases the movie',
    row: { digitalReleaseDate: dayOffset(60) },
  },
];

step('seeding one movie row per case of the rule');
const caseRows = [];
for (const [index, testCase] of CASES.entries()) {
  // The rule's inputs are the full four-field shape — missing fields read
  // as undefined, not null — so every case starts from explicit nulls.
  const row = {
    theatricalReleaseDate: null,
    digitalReleaseDate: null,
    physicalReleaseDate: null,
    year: null,
    ...testCase.row,
  };
  const title = `E2E Case ${String(index + 1).padStart(2, '0')}: ${testCase.name}`;
  const [inserted] = await db
    .insert(schema.movies)
    .values({ title, ...row })
    .returning({ id: schema.movies.id });
  caseRows.push({ ...testCase, row, title, id: inserted.id, expected: movieIsReleased(row, NOW) });
}
const expectedReleased = caseRows.filter((row) => row.expected);
pass(
  `seeded ${caseRows.length} case rows (${expectedReleased.length} released by the JS rule, ${caseRows.length - expectedReleased.length} waiting)`,
);

// ------------------------------------------------------------- missing list
step('the missing list picks up exactly the released movies');
const libraryStore = createMovieLibraryStore(db);
const missingRows = await libraryStore.listMissingMovies({});
const missingIds = new Set(missingRows.map((row) => row.id));
checkEqual(
  'listMissingMovies returns exactly the released rows',
  idSetKey(missingIds),
  idSetKey(new Set(expectedReleased.map((row) => row.id))),
);
checkEqual(
  'countMissingMovies counts exactly the released rows',
  await libraryStore.countMissingMovies(),
  expectedReleased.length,
);

// --------------------------------------------------------------- statistics
step('the statistics count with the same rule');
const windowStart = new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000);
const monthStart = new Date(Date.UTC(CURRENT_YEAR, NOW.getUTCMonth(), 1));
const stats = await createStatsStore(db).moduleStats('movies', NOW, windowStart, monthStart);
checkEqual(
  'the state query counts the released rows as missing',
  stats.counts.missing,
  expectedReleased.length,
);
checkEqual(
  'the monitored count is every seeded row',
  stats.counts.monitored,
  caseRows.length,
);
checkEqual('no seeded row has a file, so nothing counts as had', stats.counts.have, 0);
// An unreleased movie that already has a file is owned, not waiting.
const [ownedEarly] = await db
  .insert(schema.movies)
  .values({
    title: 'E2E Owned Before Release',
    digitalReleaseDate: dayOffset(30),
    filePath: '/movies/owned-early.mkv',
  })
  .returning({ id: schema.movies.id });
const ownedStats = await createStatsStore(db).moduleStats('movies', NOW, windowStart, monthStart);
checkEqual('an unreleased movie with a file counts as had', ownedStats.counts.have, 1);
checkEqual(
  'and does not change the missing count',
  ownedStats.counts.missing,
  expectedReleased.length,
);
await db.delete(schema.movies).where(eq(schema.movies.id, ownedEarly.id));

// -------------------------------------------------------------------- sweep
step('the wanted sweep searches exactly the released movies');
// The sweep's early-bail gate and its profile fallback run over real rows:
// one enabled indexer, and the movies module's default quality profile.
await db.insert(schema.indexers).values({
  name: 'E2E Indexer',
  protocol: 'torznab',
  baseUrl: 'http://127.0.0.1:1',
  categories: [],
  enabled: true,
});
const silentLogger = { info: () => undefined, warn: () => undefined };
const profileStore = createQualityProfileStore(db, 'movies');
await bootstrapDefaultQualityProfile(profileStore, silentLogger, allQualities());

const searchQueries = [];
const warnings = [];
const sweepSummary = await runMovieWantedSearch(
  {
    wantedStore: createMovieWantedStore(db),
    grabStore: createDownloadGrabStore(db),
    grabService: {
      // Tripwire: the stub indexer answers no releases, so the sweep must
      // never reach the grab.
      grab: async () => {
        throw new Error('the sweep grabbed with no releases returned');
      },
    },
    // The network boundary, stubbed: the fan-out is unrelated to the rule.
    indexerSearch: {
      search: async (request) => {
        searchQueries.push(request.query);
        return { results: [], errors: [] };
      },
    },
    indexerStore: createIndexerStore(db),
    profileStore,
  },
  { warn: (...args) => warnings.push(args) },
);
checkEqual('the sweep selected exactly the released movies', sweepSummary.candidates, expectedReleased.length);
checkEqual('the sweep searched every selected movie', sweepSummary.searched, expectedReleased.length);
checkEqual('no release matched, so nothing was grabbed', sweepSummary.grabbed, 0);
checkEqual('every movie had a usable profile, so nothing was skipped', sweepSummary.skipped, 0);
checkEqual('no movie errored', sweepSummary.errors, 0);
checkEqual('the sweep warned about nothing', warnings, []);
checkEqual(
  'one indexer search per selected movie',
  searchQueries.length,
  expectedReleased.length,
);

const stampedRows = await db
  .select({ id: schema.movies.id })
  .from(schema.movies)
  .where(isNotNull(schema.movies.lastWantedSearchAt));
const sweptIds = new Set(stampedRows.map((row) => row.id));
checkEqual(
  'the sweep stamped exactly the released movies',
  idSetKey(sweptIds),
  idSetKey(new Set(expectedReleased.map((row) => row.id))),
);

// --------------------------------------------------- the per-case row table
step('the rule, one row per case (JS rule vs the real queries)');
console.log(
  '   case                                                        JS rule  missing list  swept',
);
let tableMismatch = false;
for (const row of caseRows) {
  const inMissing = missingIds.has(row.id);
  const inSweep = sweptIds.has(row.id);
  const agrees = row.expected === inMissing && row.expected === inSweep;
  if (!agrees) {
    tableMismatch = true;
  }
  console.log(
    `   ${agrees ? 'PASS' : 'FAIL'}  ${row.name.padEnd(58)} ${String(row.expected).padEnd(8)} ${String(inMissing).padEnd(12)} ${String(inSweep)}`,
  );
}
check('every case of the rule agrees across the JS rule, the missing list, the statistics and the sweep', !tableMismatch);

// ------------------------------------------------- a moved date flips both
step('a moved release date flips the rule through the real queries (#519 acceptance)');
const [flipRow] = await db
  .insert(schema.movies)
  .values({ title: 'E2E Flip Check', digitalReleaseDate: dayOffset(-100) })
  .returning({ id: schema.movies.id });
const flipIds = async () => new Set((await libraryStore.listMissingMovies({})).map((row) => row.id));
check('a released movie sits on the missing list', (await flipIds()).has(flipRow.id));
await db
  .update(schema.movies)
  .set({ digitalReleaseDate: dayOffset(100) })
  .where(eq(schema.movies.id, flipRow.id));
check('a date pushed into the future un-releases it', !(await flipIds()).has(flipRow.id));
await db
  .update(schema.movies)
  .set({ digitalReleaseDate: TODAY })
  .where(eq(schema.movies.id, flipRow.id));
check('a date pulled back to today re-releases it', (await flipIds()).has(flipRow.id));
await db.delete(schema.movies).where(eq(schema.movies.id, flipRow.id));

// --------------------------------------------- the refresh writes null dates
step('the refresh writes all three dates — null included (#519 review)');
const storedDates = {
  theatricalReleaseDate: '2020-01-01',
  digitalReleaseDate: '2020-06-01',
  physicalReleaseDate: '2020-09-01',
};
const [nullRow] = await db
  .insert(schema.movies)
  .values({ title: 'E2E Refresh Nulls', tmdbId: 901, year: 2020, ...storedDates })
  .returning({ id: schema.movies.id });
const [failedRow] = await db
  .insert(schema.movies)
  .values({
    title: 'E2E Refresh Failure',
    tmdbId: 902,
    year: 2021,
    theatricalReleaseDate: '2021-01-01',
    digitalReleaseDate: '2021-06-01',
    physicalReleaseDate: '2021-09-01',
  })
  .returning({ id: schema.movies.id });

const seenOptions = [];
const provider = {
  searchMovies: async () => [],
  getMovie: async (tmdbId, options) => {
    seenOptions.push(options);
    if (tmdbId === 902) {
      throw new MovieMetadataError('rate_limited');
    }
    // A successful run whose dates are all null: TMDB knows the movie but
    // reports no dates for the country — an answer, not an absence.
    return {
      tmdbId,
      title: 'E2E Refresh Nulls',
      overview: null,
      posterUrl: null,
      backdropUrl: null,
      backdropPath: null,
      releaseDate: null,
      theatricalReleaseDate: null,
      digitalReleaseDate: null,
      physicalReleaseDate: null,
      runtimeMinutes: null,
      genres: [],
      collection: null,
    };
  },
};
const refreshSummary = await runMovieMetadataRefresh(
  createMovieRefreshStore(db),
  provider,
  { releaseDateCountry: 'DE' },
);
checkEqual('the refresh scans both identified movies', refreshSummary.moviesScanned, 2);
checkEqual('the answered movie refreshes', refreshSummary.moviesRefreshed, 1);
checkEqual('the failed movie counts as failed', refreshSummary.moviesFailed, 1);
checkEqual('only the null-write updates a row', refreshSummary.moviesUpdated, 1);
checkEqual(
  'the configured country reaches the provider through the movie lookup',
  seenOptions,
  [{ releaseDateCountry: 'DE' }, { releaseDateCountry: 'DE' }],
);

const datesOf = async (movieId) => {
  const [row] = await db
    .select({
      theatrical: schema.movies.theatricalReleaseDate,
      digital: schema.movies.digitalReleaseDate,
      physical: schema.movies.physicalReleaseDate,
    })
    .from(schema.movies)
    .where(eq(schema.movies.id, movieId));
  return [row.theatrical, row.digital, row.physical];
};
checkEqual(
  'a successful run nulls the stored dates — null is an answer',
  await datesOf(nullRow.id),
  [null, null, null],
);
checkEqual(
  'a failed run keeps the stored dates',
  await datesOf(failedRow.id),
  ['2021-01-01', '2021-06-01', '2021-09-01'],
);

// ------------------------------------------- a re-match during the refresh
step('a movie re-matched during a refresh run keeps the new match\'s data');
const { createMovieManagementStore } = await import(
  '../apps/server/dist/movie-management/store.js'
);
const [rematchRow] = await db
  .insert(schema.movies)
  .values({ title: 'E2E Re-match', tmdbId: 903, year: 2001, digitalReleaseDate: '2001-06-01' })
  .returning({ id: schema.movies.id });
const newMatch = {
  year: CURRENT_YEAR + 1,
  releaseDates: {
    theatricalReleaseDate: dayOffset(200),
    digitalReleaseDate: null,
    physicalReleaseDate: null,
  },
};
await runMovieMetadataRefresh(
  createMovieRefreshStore(db),
  {
    ...provider,
    getMovie: async (tmdbId) => {
      if (tmdbId !== 903) {
        throw new MovieMetadataError('rate_limited');
      }
      // The run has listed the movie under its old id; the re-match lands
      // while the old id's metadata is being fetched.
      await createMovieManagementStore(db).setTmdbId(rematchRow.id, 904, 903, newMatch);
      return {
        ...(await provider.getMovie(tmdbId, {})),
        releaseDate: '2001-01-01',
        digitalReleaseDate: '2001-06-01',
      };
    },
  },
  { releaseDateCountry: 'US' },
);
checkEqual(
  'the old match\'s dates are not written over the new match\'s',
  await datesOf(rematchRow.id),
  [dayOffset(200), null, null],
);
check('the re-matched unreleased movie is not searched', !(await flipIds()).has(rematchRow.id));

cleanup();
console.log(
  '\nverify:movie-release: PASSED — the #519 released rule verified against a real Postgres 18: one row per rule case through the missing list, the statistics and the wanted sweep, the moved-date flip, and the refresh\'s null-date writes.',
);
process.exit(0);