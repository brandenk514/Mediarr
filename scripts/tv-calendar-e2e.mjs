#!/usr/bin/env node
// tv-calendar-e2e.mjs — repeatable real-environment verification of the
// calendar / missing-episode queries (issue #102).
//
// Stands up a throwaway Postgres 18 container (the major CI uses), applies
// the repo migrations, seeds series/seasons/episodes directly (no media
// server needed — the calendar reads tracked TV rows), then exercises the
// same createTvCalendarStore(db) the routes use and asserts:
//   - the air-date window is inclusive at both bounds and ordered,
//   - episodes without an air date never appear,
//   - the missing predicate is monitored ∧ aired ∧ no file,
//   - DTO serialization derives hasFile and ISO air dates,
//   - the jsonb quality slot passes through to the DTO when it matches the
//     TV_EPISODE_QUALITY contract, and reports null when it doesn't (#112).
// The container is torn down even on failure.
//
// Requires: a running docker daemon and built workspaces (`npm run build`).
// Usage: npm run verify:calendar

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTAINER = 'mediarr-tv-calendar-e2e';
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
  console.error(`\nverify:calendar: FAILED: ${message}`);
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
spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' });
pass('docker reachable, workspaces built, previous run cleaned');

// Loaded only after the artifact check above, so an unbuilt workspace fails
// with the friendly message instead of a module-resolution stack trace.
const { createDb, runMigrations, schema } = await import('@mediarr/db');
const { createTvCalendarStore, toCalendarEpisodeDto } = await import('@mediarr/module-tv');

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
step('seeding series/seasons/episodes');
const MS_PER_DAY = 86_400_000;
const now = Date.now();

async function seedSeries(title) {
  const [series] = await db
    .insert(schema.tvSeries)
    .values({ title })
    .returning({ id: schema.tvSeries.id });
  return series.id;
}

async function seedSeason(seriesId, seasonNumber) {
  const [season] = await db
    .insert(schema.tvSeasons)
    .values({ seriesId, seasonNumber })
    .returning({ id: schema.tvSeasons.id });
  return season.id;
}

async function seedEpisode(seasonId, episodeNumber, fields) {
  const [episode] = await db
    .insert(schema.tvEpisodes)
    .values({ seasonId, episodeNumber, ...fields })
    .returning({ id: schema.tvEpisodes.id });
  return episode.id;
}

const windowSeries = await seedSeries('Window Show');
const windowSeason = await seedSeason(windowSeries, 1);
// Fixed 2030 dates so window-boundary assertions never race the clock.
const window = {
  start: new Date('2030-01-10T00:00:00.000Z'),
  end: new Date('2030-01-16T23:59:59.999Z'),
};
const ids = {
  beforeStart: await seedEpisode(windowSeason, '0', {
    title: 'Just before the window',
    airDate: new Date(window.start.getTime() - 1),
  }),
  atStart: await seedEpisode(windowSeason, '1', {
    title: 'Exactly at the start bound',
    airDate: window.start,
  }),
  midWindow: await seedEpisode(windowSeason, '2', {
    title: 'Mid window',
    airDate: new Date('2030-01-13T05:00:00.000Z'),
  }),
  atEnd: await seedEpisode(windowSeason, '3', {
    title: 'Exactly at the end bound',
    airDate: window.end,
  }),
  afterEnd: await seedEpisode(windowSeason, '4', {
    title: 'Just after the window',
    airDate: new Date(window.end.getTime() + 1),
  }),
  noAirDate: await seedEpisode(windowSeason, '5', { title: 'No air date', airDate: null }),
};

const missingSeries = await seedSeries('Missing Show');
const missingSeason = await seedSeason(missingSeries, 1);
const missingIds = {
  airedNoFile: await seedEpisode(missingSeason, '1', {
    title: 'Aired, monitored, no file',
    airDate: new Date(now - 5 * MS_PER_DAY),
    // jsonb that does not match the TV_EPISODE_QUALITY contract — the slot
    // predates the contract, so the DTO must report it as ungraded (#112).
    quality: { oops: true },
  }),
  airedWithFile: await seedEpisode(missingSeason, '2', {
    title: 'Aired and on disk',
    airDate: new Date(now - 3 * MS_PER_DAY),
    filePath: '/tv/Missing Show/Season 01/Missing Show S01E02.mkv',
    // A graded quality as the import engine writes it (#110).
    quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
  }),
  airedUnmonitored: await seedEpisode(missingSeason, '3', {
    title: 'Aired but unmonitored',
    airDate: new Date(now - MS_PER_DAY),
    monitored: false,
  }),
  unaired: await seedEpisode(missingSeason, '4', {
    title: 'Not aired yet',
    airDate: new Date(now + 2 * MS_PER_DAY),
  }),
};
pass('seeded 6 window episodes + 4 missing-scenario episodes');

// ------------------------------------------------------------ window query
step('listEpisodesInWindow: inclusive bounds, ordered, null air dates excluded');
const calendarStore = createTvCalendarStore(db);
const inWindow = await calendarStore.listEpisodesInWindow(window.start, window.end);
checkEqual(
  'exactly the in-bounds episodes were returned, in air-date order',
  inWindow.map((row) => row.episodeId),
  [ids.atStart, ids.midWindow, ids.atEnd],
);
check(
  'the bound-exclusive episodes stayed out',
  !inWindow.some((row) => row.episodeId === ids.beforeStart || row.episodeId === ids.afterEnd),
);
check(
  'the episode without an air date never appears',
  !inWindow.some((row) => row.episodeId === ids.noAirDate),
);
checkEqual(
  'rows are ordered by air date',
  inWindow.map((row) => row.airDate.getTime()),
  [...inWindow.map((row) => row.airDate.getTime())].sort((a, b) => a - b),
);
check(
  'series/season context is joined onto every row',
  inWindow.every(
    (row) =>
      row.seriesId === windowSeries &&
      row.seriesTitle === 'Window Show' &&
      row.seasonNumber === 1 &&
      typeof row.episodeNumber === 'string',
  ),
);

// ----------------------------------------------------------- missing query
step('listMissingEpisodes: monitored ∧ aired ∧ no file');
const missing = await calendarStore.listMissingEpisodes(new Date(now));
checkEqual(
  'only the aired-monitored-fileless episode is missing',
  missing.map((row) => row.episodeId),
  [missingIds.airedNoFile],
);
check(
  'aired-with-file, unmonitored and unaired episodes are not missing',
  !missing.some(
    (row) =>
      row.episodeId === missingIds.airedWithFile ||
      row.episodeId === missingIds.airedUnmonitored ||
      row.episodeId === missingIds.unaired,
  ),
);

// -------------------------------------------------------------- DTO shape
step('toCalendarEpisodeDto serialization');
const dto = toCalendarEpisodeDto(missing[0]);
checkEqual('hasFile is false without a file link', dto.hasFile, false);
check('airDate serializes as a full ISO timestamp', /^\d{4}-\d{2}-\d{2}T/.test(dto.airDate), dto.airDate);
const withFileRow = (await calendarStore.listEpisodesInWindow(
  new Date(now - 4 * MS_PER_DAY),
  new Date(now - 2 * MS_PER_DAY),
))[0];
checkEqual('hasFile is true when filePath is set', toCalendarEpisodeDto(withFileRow).hasFile, true);

// ------------------------------------------------------------- quality slot
step('quality slot serialization (#112)');
// Compared field by field: jsonb does not preserve key order, so a
// string-equality check on the whole object would be an assertion artifact.
const gradedQuality = toCalendarEpisodeDto(withFileRow).quality;
check(
  'a contract-shaped jsonb quality passes through to the DTO',
  gradedQuality !== null &&
    gradedQuality.resolution === '1080p' &&
    gradedQuality.source === 'web' &&
    gradedQuality.gradedFrom === 'filename',
  JSON.stringify(gradedQuality),
);
checkEqual('a malformed jsonb quality is reported as null', dto.quality, null);

cleanup();
console.log('\nverify:calendar: PASSED — calendar + missing queries verified against a real Postgres 18.');
process.exit(0);