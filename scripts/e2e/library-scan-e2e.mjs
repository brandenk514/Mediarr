#!/usr/bin/env node
// library-scan-e2e.mjs — from a folder of files to a library (issue #648), on
// the full docker compose stack and through the public API:
//
//   1. media folders for movies, TV and music are added, and scanned by themselves
//   2. every file gets its title: from the names for movies and TV, from the
//      tags for music
//   3. one movie more and another scan: one title more, and no other changed
//   4. a renamed file stays with its title, and a deleted one is missing
//
// The files are made with ffmpeg. Everything is removed afterwards.
//
// Requires docker, ffmpeg and node. The first run builds both images.
// Usage: npm run verify:library-scan [-- --keep]
//
// Without docker, a server that runs on this machine can be used. Its library has
// to be empty, and the files are made in a new folder inside --data:
//   ADMIN_USERNAME=… ADMIN_PASSWORD=… npm run verify:library-scan -- \
//     --server http://localhost:3000 --data /tmp

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const PROJECT = 'mediarr-e2e';
const WAIT_MS = 240_000;

const { values: options } = parseArgs({
  options: {
    keep: { type: 'boolean', default: false },
    server: { type: 'string' },
    data: { type: 'string' },
  },
});
const usesDocker = options.server === undefined;
const work = await mkdtemp(join(options.data ?? tmpdir(), 'mediarr-e2e-'));
const media = join(work, 'media');
const envFile = join(work, 'mediarr.env');
/** Where the server sees the files. */
const mediaInServer = usesDocker ? '/data' : media;

const username = usesDocker ? 'admin' : (process.env.ADMIN_USERNAME ?? 'admin');
const password = usesDocker ? randomBytes(12).toString('hex') : (process.env.ADMIN_PASSWORD ?? '');
const port = process.env.MEDIARR_PORT ?? '8080';
const api = `${options.server ?? `http://localhost:${port}`}/api/v1`;
let cookie = '';

const step = (message) => console.log(`\n== ${message} ==`);

function check(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
  console.log(`   PASS: ${label}`);
}

const compose = (...args) =>
  spawnSync(
    'docker',
    ['compose', '-p', PROJECT, '-f', join(repoRoot, 'compose.yml'), '--env-file', envFile, ...args],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  ).status === 0;

async function call(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  const sent = response.headers.get('set-cookie');
  if (sent !== null) cookie = sent.split(';')[0];
  return response.status === 204 ? null : response.json();
}

/** Asks until the answer is not null. */
async function until(what, ask) {
  const end = Date.now() + WAIT_MS;
  for (;;) {
    const answer = await ask().catch(() => null);
    if (answer !== null) return answer;
    if (Date.now() > end) throw new Error(`${what}: nothing after ${WAIT_MS / 1000} seconds`);
    await sleep(1000);
  }
}

async function makeFile(path, kind, tags = {}) {
  const file = join(media, path);
  await mkdir(dirname(file), { recursive: true });
  const sound = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2'];
  const picture = ['-f', 'lavfi', '-i', 'testsrc2=duration=2:size=320x240:rate=10'];
  const input = kind === 'video' ? [...picture, ...sound, '-c:v', 'libx264', '-c:a', 'aac'] : sound;
  const metadata = Object.entries(tags).flatMap(([key, value]) => ['-metadata', `${key}=${value}`]);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...input, ...metadata, file]);
}

/** Waits until every media folder is scanned, and its files are looked up. */
const scanned = (files) =>
  until(`a library of ${files} files`, async () => {
    const list = (await call('/library-scans')).scans;
    const isDone = list.every(
      (scan) =>
        scan.status === 'completed' &&
        scan.files.new === 0 &&
        !scan.waiting,
    );
    const found = list.reduce((sum, scan) => sum + scan.files.identified, 0);
    return isDone && found === files ? true : null;
  });

/** Scans the folder of a media type again. */
async function scanAgain(moduleId, files) {
  // Another scan must not count as this one.
  const before = new Date().toISOString();
  await call('/library-scans', { method: 'POST', body: { moduleId } });
  await until(`the scan of ${moduleId}`, async () => {
    const { scans: list } = await call('/library-scans');
    const scan = list.find((each) => each.moduleId === moduleId);
    const isDone = scan.status === 'completed' && scan.startedAt >= before && scan.files.new === 0;
    return isDone && scan.files.identified === files ? scan : null;
  });
}

const movies = async () =>
  (await call('/modules/movies/library')).movies
    .map(({ id, title, year, filePath }) => ({ id, title, year, filePath }))
    .sort((a, b) => a.title.localeCompare(b.title));

async function run() {
  step('making the files');
  await chmod(work, 0o755);
  await makeFile('movies/Sample Movie One (2020).mp4', 'video');
  await makeFile('movies/Sample Movie Two (2022)/Sample Movie Two (2022).mkv', 'video');
  await makeFile('tv/Sample Show (2021)/Season 01/Sample Show S01E01.mkv', 'video');
  await makeFile('tv/Sample Show (2021)/Season 01/Sample Show S01E02.mkv', 'video');
  const album = { artist: 'Sample Artist', album_artist: 'Sample Artist', album: 'Sample Album' };
  await makeFile('music/a/1.flac', 'sound', { ...album, title: 'First Song', track: 1 });
  await makeFile('music/a/2.flac', 'sound', { ...album, title: 'Second Song', track: 2 });
  // The server in the container is another user.
  if (usesDocker) spawnSync('chmod', ['-R', 'a+rwX', media]);

  if (usesDocker) {
    step('starting the stack');
    await writeFile(
      envFile,
      [
        `POSTGRES_PASSWORD=${randomBytes(12).toString('hex')}`,
        `ADMIN_USERNAME=${username}`,
        `ADMIN_PASSWORD=${password}`,
        `CREDENTIAL_KEY=${randomBytes(32).toString('hex')}`,
        `MEDIARR_DATA_DIR=${media}`,
        `MEDIARR_PORT=${port}`,
        'ALLOW_INSECURE_HTTP=true',
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
    compose('down', '-v');
    if (!compose('up', '-d', '--build')) throw new Error('docker compose up failed');
  }
  await until('the server', async () => ((await call('/health')).status === 'ok' ? true : null));
  await call('/auth/login', { method: 'POST', body: { username, password } });

  step('adding the media folders');
  check('the library is empty', await movies(), []);
  for (const moduleId of ['movies', 'tv', 'music']) {
    const body = { moduleId, path: `${mediaInServer}/${moduleId}` };
    await call('/root-folders', { method: 'POST', body });
  }
  await scanned(6);
  const before = await movies();
  check('both movies are there', before.map(({ title, year }) => [title, year]), [
    ['Sample Movie One', 2020],
    ['Sample Movie Two', 2022],
  ]);
  const { series } = await call('/modules/tv/series');
  // Without a TMDB key the series keeps the name of its folder.
  check('the series is there', series.map(({ title }) => title), ['Sample Show (2021)']);
  const season = await call(`/modules/tv/series/${series[0].id}/seasons/1`);
  check(
    'both of its episodes have their file',
    season.episodes.map(({ episodeNumber, hasFile }) => [episodeNumber, hasFile]),
    [
      ['1', true],
      ['2', true],
    ],
  );
  const { albums } = await call('/modules/music/albums');
  check('the album comes from the tags', albums.map(({ title }) => title), ['Sample Album']);
  const { tracks } = await call(`/modules/music/albums/${albums[0].id}`);
  check('with both songs', tracks.map(({ title }) => title), ['First Song', 'Second Song']);
  check('nothing waits to be matched', (await call('/library-match')).step, 'done');

  step('adding a movie');
  await makeFile('movies/Sample Movie Three (2023).mp4', 'video');
  await scanAgain('movies', 3);
  const after = await movies();
  check('one title more', after.length, 3);
  check(
    'the others are as they were',
    after.filter(({ title }) => title !== 'Sample Movie Three'),
    before,
  );

  step('renaming one movie, and deleting another');
  await rename(
    join(media, 'movies/Sample Movie One (2020).mp4'),
    join(media, 'movies/Sample Movie One (2020) 1080p.mp4'),
  );
  await rm(join(media, 'movies/Sample Movie Three (2023).mp4'));
  await scanAgain('movies', 2);
  // A file counts as gone when a second scan does not find it either.
  await scanAgain('movies', 2);
  check(
    'the renamed file stays with its title, and adds none',
    (await movies()).map(({ id }) => id),
    after.map(({ id }) => id),
  );
  const { movies: missing } = await call('/modules/movies/missing');
  check('only the deleted one is missing', missing.map(({ title }) => title), [
    'Sample Movie Three',
  ]);
}

let failure = null;
try {
  await run();
  console.log('\nverify:library-scan: PASSED');
} catch (error) {
  failure = error;
  console.error(`\nverify:library-scan: FAILED: ${error.message}`);
}
if (options.keep) {
  console.log(`--keep: the files are in ${work}${usesDocker ? `, and ${PROJECT} keeps running` : ''}`);
} else {
  if (usesDocker) compose('down', '-v');
  await rm(work, { recursive: true, force: true });
}
process.exit(failure === null ? 0 : 1);
