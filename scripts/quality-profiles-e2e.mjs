#!/usr/bin/env node
// quality-profiles-e2e.mjs — repeatable real-environment verification of the
// quality-profile schema + service (issue #109).
//
// Stands up a throwaway Postgres 18 container (the major CI uses), applies
// the repo migrations, then exercises the same store/service/bootstrap the
// server uses and asserts:
//   - the startup bootstrap seeds the default "Any" profile idempotently
//     with the full static quality catalog,
//   - profile CRUD round-trips through the Drizzle store (jsonb qualities),
//   - name conflicts and duplicate quality pairs are rejected,
//   - the default profile is protected from deletion,
//   - series assignment round-trips, and deleting an assigned profile falls
//     the series back to null via the FK's ON DELETE SET NULL.
// The container is torn down even on failure.
//
// Requires: a running docker daemon and built workspaces (`npm run build`).
// Usage: npm run verify:quality-profiles

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTAINER = 'mediarr-quality-profiles-e2e';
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
  console.error(`\nverify:quality-profiles: FAILED: ${message}`);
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

async function expectServiceError(label, promise, status, code) {
  try {
    await promise;
  } catch (error) {
    check(
      label,
      error.status === status && error.code === code,
      `expected ${status}/${code}, got ${error.status}/${error.code}`,
    );
    return;
  }
  fail(`${label} — expected ${status}/${code}, but the call resolved`);
}

// ---------------------------------------------------------------- preflight
step('preflight');
if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  fail('docker daemon not reachable');
}
for (const artifact of [
  'packages/db/dist/index.js',
  'apps/server/dist/quality-profiles/service.js',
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
const { allQualities } = await import('@mediarr/shared');
const { createQualityProfileStore } = await import('../apps/server/dist/quality-profiles/store.js');
const { createQualityProfileService } = await import(
  '../apps/server/dist/quality-profiles/service.js'
);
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

const silentLogger = { info: () => undefined, warn: () => undefined };
const store = createQualityProfileStore(db);
const service = createQualityProfileService({ store });

// ------------------------------------------------------- default bootstrap
step('bootstrap seeds the default "Any" profile (idempotent)');
await bootstrapDefaultQualityProfile(store, silentLogger);
const defaults = (await service.list()).filter((profile) => profile.isDefault);
checkEqual('exactly one default profile exists', defaults.length, 1);
checkEqual('the default is named "Any"', defaults[0].name, 'Any');
checkEqual(
  'the default carries the full static catalog, best first',
  defaults[0].qualities,
  allQualities(),
);
checkEqual('the default allows upgrades', defaults[0].upgradeAllowed, true);
await bootstrapDefaultQualityProfile(store, silentLogger);
checkEqual('a second bootstrap run does not duplicate the seed', (await service.list()).length, 1);

// ------------------------------------------------------------------- CRUD
step('profile CRUD round-trips through the Drizzle store');
const hdQualities = [
  { resolution: '1080p', source: 'bluray' },
  { resolution: '720p', source: 'web' },
];
const hd = await service.create({ name: 'HD', qualities: hdQualities, upgradeAllowed: false });
checkEqual('created profile keeps the requested order', hd.qualities, hdQualities);
checkEqual('created profile is not the default', hd.isDefault, false);
check('created profile serializes an ISO createdAt', /^\d{4}-\d{2}-\d{2}T/.test(hd.createdAt), hd.createdAt);

const updated = await service.update(hd.id, {
  name: 'HD+',
  qualities: [{ resolution: '2160p', source: 'web' }],
  upgradeAllowed: true,
});
checkEqual('update renames the profile', updated.name, 'HD+');
checkEqual('update replaces the quality allow-list', updated.qualities, [
  { resolution: '2160p', source: 'web' },
]);

await expectServiceError(
  'a duplicate name is rejected with 409 name_conflict',
  service.create({ name: 'HD+', qualities: [{ resolution: '480p', source: 'dvd' }], upgradeAllowed: true }),
  409,
  'name_conflict',
);
await expectServiceError(
  'duplicate quality pairs are rejected with 400 duplicate_quality',
  service.create({
    name: 'Dupes',
    qualities: [
      { resolution: '720p', source: 'web' },
      { resolution: '720p', source: 'web' },
    ],
    upgradeAllowed: true,
  }),
  400,
  'duplicate_quality',
);
await expectServiceError(
  'the default profile is protected from deletion',
  service.remove(defaults[0].id),
  409,
  'default_protected',
);

// -------------------------------------------------------- series assignment
step('series→profile assignment round-trips; deletion falls back to null');
const [series] = await db
  .insert(schema.tvSeries)
  .values({ title: 'Assignment Show' })
  .returning({ id: schema.tvSeries.id });

checkEqual(
  'an unassigned series has a null profile (→ default)',
  await store.getSeriesQualityProfileId(series.id),
  null,
);
const assigned = await service.assignSeriesProfile(series.id, hd.id);
checkEqual('assignment echoes the pair', assigned, { seriesId: series.id, profileId: hd.id });
checkEqual('the assignment persists', await store.getSeriesQualityProfileId(series.id), hd.id);
await service.assignSeriesProfile(series.id, null);
checkEqual('a null reset falls the series back to the default', await store.getSeriesQualityProfileId(series.id), null);

await service.assignSeriesProfile(series.id, hd.id);
await service.remove(hd.id);
checkEqual(
  'deleting an assigned profile nulls the series via ON DELETE SET NULL',
  await store.getSeriesQualityProfileId(series.id),
  null,
);
await expectServiceError(
  'assigning an unknown profile is rejected with 400 unknown_profile',
  service.assignSeriesProfile(series.id, randomUUID()),
  400,
  'unknown_profile',
);
await expectServiceError(
  'assigning to an unknown series is rejected with 404 series_not_found',
  service.assignSeriesProfile(randomUUID(), defaults[0].id),
  404,
  'series_not_found',
);

cleanup();
console.log(
  '\nverify:quality-profiles: PASSED — quality-profile schema, service and assignment verified against a real Postgres 18.',
);
process.exit(0);