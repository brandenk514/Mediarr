#!/usr/bin/env node
// tv-import-e2e.mjs — repeatable real-environment verification of the TV
// import engine (issue #92).
//
// Stands up a throwaway Postgres 18 container (the major CI uses), applies
// the repo migrations, seeds a media server / libraries / items per the #86
// walker details contract, runs the same runTvImport(createTvImportStore(db))
// call the queue worker makes — twice, to prove idempotency — and asserts
// rows, FK links, attribution order (provider id > title > create),
// multi-episode expansion, non-TV library exclusion, and the parse success
// rate. The container is torn down even on failure.
//
// Requires: a running docker daemon and built workspaces (`npm run build`).
// Usage: npm run verify:import

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTAINER = 'mediarr-tv-import-e2e';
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
    db = null;
  }
}

function fail(message) {
  console.error(`\nverify:import: FAILED: ${message}`);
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

// ---------------------------------------------------------------- preflight
step('preflight');
if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  fail('docker daemon not reachable');
}
for (const artifact of ['packages/db/dist/index.js', 'modules/tv/dist/index.js']) {
  try {
    await access(join(repoRoot, artifact));
  } catch {
    fail(`missing built workspace artifact ${artifact} — run \`npm run build\` first`);
  }
}
// Start from nothing so reruns are reproducible.
spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' });
pass('docker reachable, workspaces built, previous run cleaned');

// Loaded only after the artifact check above, so an unbuilt workspace fails
// with the friendly message instead of a module-resolution stack trace.
const { createDb, runMigrations, schema } = await import('@mediarr/db');
const { createTvImportStore, runTvImport } = await import('@mediarr/module-tv');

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
    spawnSync('docker', ['exec', CONTAINER, 'pg_isready', '-U', 'mediarr', '-d', 'mediarr'], {
      stdio: 'ignore',
    }).status === 0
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
pass('all migrations applied');

// -------------------------------------------------------------------- seed
step('seeding libraries and items (#86 walker details contract)');
const [server] = await db
  .insert(schema.mediaServers)
  .values({
    name: 'TV Import E2E',
    type: 'jellyfin',
    // Never dialed: the import reads synced rows, not the media server.
    url: 'http://media-server.invalid:8096',
  })
  .returning({ id: schema.mediaServers.id });

const [tvLibrary] = await db
  .insert(schema.mediaLibraries)
  .values({
    mediaServerId: server.id,
    externalId: 'tv-lib-1',
    contentType: 'tvshows',
    moduleId: 'tv',
    name: 'TV Shows',
  })
  .returning({ id: schema.mediaLibraries.id });

const [movieLibrary] = await db
  .insert(schema.mediaLibraries)
  .values({
    mediaServerId: server.id,
    externalId: 'movie-lib-1',
    contentType: 'movies',
    moduleId: 'movies',
    name: 'Movies',
  })
  .returning({ id: schema.mediaLibraries.id });

// Pre-existing series for attribution testing: an item carrying this TMDB id
// must match it by provider id even when its title differs.
const [existingSeries] = await db
  .insert(schema.tvSeries)
  .values({ title: 'Existing Show (2019)', tmdbId: 424242 })
  .returning({ id: schema.tvSeries.id });

async function seedItem(libraryId, externalId, title, contentType, details) {
  const [row] = await db
    .insert(schema.mediaItems)
    .values({ mediaLibraryId: libraryId, externalId, title, contentType, details })
    .returning({ id: schema.mediaItems.id });
  return row.id;
}

const items = {
  // Walker numbering + string provider id (Jellyfin sends ProviderIds as
  // strings): matches the pre-existing series by TMDB id, not by title.
  pilot: await seedItem(tvLibrary.id, 'ep-1', 'Pilot', 'episode', {
    filePath: '/tv/Existing Show (2019)/Season 01/Existing Show S01E01.mkv',
    seasonNumber: 1,
    episodeNumber: 1,
    seriesTitle: 'Existing Show (2019)',
    providerIds: { Tmdb: '424242' },
  }),
  // Walker numbering, no provider id: matches the same series by title.
  second: await seedItem(tvLibrary.id, 'ep-2', 'Second Episode', 'episode', {
    filePath: '/tv/Existing Show (2019)/Season 01/Existing Show S01E02.mkv',
    seasonNumber: 1,
    episodeNumber: 2,
    seriesTitle: 'Existing Show (2019)',
  }),
  // No walker numbering — filename parse fallback; the multi-episode file
  // writes one row per episode number, both linked to this single item.
  multi: await seedItem(tvLibrary.id, 'ep-3', 'Multi-Episode File', 'episode', {
    filePath: '/tv/Brand New Show (2023)/Season 02/Brand New Show S02E03E04.mkv',
    seriesTitle: 'Brand New Show (2023)',
  }),
  // Series named, filename unparseable — reported, never created.
  mystery: await seedItem(tvLibrary.id, 'ep-4', 'Mystery File', 'episode', {
    filePath: '/tv/downloads/mystery-file.mkv',
    seriesTitle: 'Mystery Collection',
  }),
  // No file path at all — reported as no_file.
  ghost: await seedItem(tvLibrary.id, 'ep-5', 'No File', 'episode', {
    seriesTitle: 'Ghost Show',
  }),
  // Non-TV content: excluded by the content-type filter.
  movie: await seedItem(movieLibrary.id, 'movie-1', 'Sample Movie', 'movie', {
    filePath: '/movies/Sample Movie (2020).mp4',
  }),
  // Episode content under a non-TV library: excluded by the module filter.
  weird: await seedItem(movieLibrary.id, 'weird-1', 'Weird Episode', 'episode', {
    filePath: '/movies/Weird S01E01.mkv',
    seasonNumber: 1,
    episodeNumber: 1,
    seriesTitle: 'Weird Show',
  }),
};
pass(`seeded 5 TV episodes + 2 non-TV items + 1 pre-existing series`);

const tvItemIds = new Set([items.pilot, items.second, items.multi, items.mystery, items.ghost]);

// ------------------------------------------------------------- import run 1
step('import run 1');
const store = createTvImportStore(db);
const run1 = await runTvImport(store);
console.log(JSON.stringify(run1, null, 2));

checkEqual('only TV-library episodes were scanned', run1.itemsScanned, 5);
checkEqual('provider-id and title attribution matched the existing series', run1.seriesMatched, 2);
checkEqual('the unmatched show was created', run1.seriesCreated, 1);
checkEqual('multi-episode file wrote one row per episode number', run1.episodesWritten, 4);
const unparsed = new Map(run1.unparsed.map((entry) => [entry.itemId, entry.reason]));
check('mystery file reported as no_numbering', unparsed.get(items.mystery) === 'no_numbering', `got ${String(unparsed.get(items.mystery))}`);
check('file-less item reported as no_file', unparsed.get(items.ghost) === 'no_file', `got ${String(unparsed.get(items.ghost))}`);
checkEqual('nothing else was reported', unparsed.size, 2);
checkEqual('parse success rate', run1.parseSuccessRate, 0.6);

// ------------------------------------------------------------ assert rows 1
step('asserting imported rows');
const series = await db.select().from(schema.tvSeries);
checkEqual('exactly two series exist (pre-existing + created)', series.length, 2);
const existingRow = series.find((row) => row.title === 'Existing Show (2019)');
const createdRow = series.find((row) => row.title === 'Brand New Show (2023)');
check('pre-existing series kept its TMDB id', existingRow?.tmdbId === 424242, `got ${String(existingRow?.tmdbId)}`);
check('created series has no TMDB id', createdRow !== undefined && createdRow.tmdbId === null);
check(
  'no series was created for unparseable or non-TV items',
  !series.some(
    (row) => row.title === 'Mystery Collection' || row.title === 'Ghost Show' || row.title === 'Weird Show',
  ),
);

const seasons = await db.select().from(schema.tvSeasons);
checkEqual('two seasons exist', seasons.length, 2);
const existingSeason = seasons.find((row) => row.seriesId === existingSeries.id);
const createdSeason = seasons.find((row) => createdRow !== undefined && row.seriesId === createdRow.id);
check('season 1 hangs off the existing series', existingSeason?.seasonNumber === 1);
check('season 2 hangs off the created series', createdSeason?.seasonNumber === 2);

const episodes = await db.select().from(schema.tvEpisodes);
checkEqual('four episode rows (multi-episode expanded, non-TV excluded)', episodes.length, 4);
const episodesByKey = new Map(episodes.map((row) => [`${row.seasonId}:${row.episodeNumber}`, row]));
const pilotRow = existingSeason ? episodesByKey.get(`${existingSeason.id}:1`) : undefined;
const secondRow = existingSeason ? episodesByKey.get(`${existingSeason.id}:2`) : undefined;
const multiRow3 = createdSeason ? episodesByKey.get(`${createdSeason.id}:3`) : undefined;
const multiRow4 = createdSeason ? episodesByKey.get(`${createdSeason.id}:4`) : undefined;
check('walker-numbered episode linked to its item and file', pilotRow?.mediaItemId === items.pilot && pilotRow?.filePath === '/tv/Existing Show (2019)/Season 01/Existing Show S01E01.mkv');
check('second episode landed beside it', secondRow?.mediaItemId === items.second);
check(
  'both multi-episode rows link to the single file item',
  multiRow3?.mediaItemId === items.multi && multiRow4?.mediaItemId === items.multi,
);
check('episode titles come from the media item', pilotRow?.title === 'Pilot');
check(
  'no episode points at a non-TV item',
  episodes.every((row) => tvItemIds.has(row.mediaItemId)),
);

// ------------------------------------------------------------- import run 2
step('import run 2 (idempotency)');
const run2 = await runTvImport(store);
console.log(JSON.stringify(run2, null, 2));
checkEqual('nothing was created the second time', run2.seriesCreated, 0);
checkEqual('every attributable item matched its series', run2.seriesMatched, 3);
checkEqual('the same four episode rows were upserted', run2.episodesWritten, 4);
checkEqual('same items scanned', run2.itemsScanned, 5);
checkEqual('same parse success rate', run2.parseSuccessRate, 0.6);
const seriesAfter = await db.select().from(schema.tvSeries);
const seasonsAfter = await db.select().from(schema.tvSeasons);
const episodesAfter = await db.select().from(schema.tvEpisodes);
checkEqual('series count unchanged', seriesAfter.length, 2);
checkEqual('season count unchanged', seasonsAfter.length, 2);
checkEqual('episode count unchanged', episodesAfter.length, 4);

cleanup();
console.log('\nverify:import: PASSED — TV import verified against a real Postgres 18.');
process.exit(0);