#!/usr/bin/env node
// calendar-api-e2e.mjs — repeatable real-environment verification of the
// cross-module calendar (#596): GET /api/v1/calendar's store, service and
// item rules against a real Postgres, the SQL the unit tests cannot run.
//
// Stands up a throwaway Postgres 18 container (the major CI uses), applies
// the repo migrations, then exercises the same stores and service the route
// runs and asserts, over a seeded library that carries one row per case:
//   - an empty library answers an empty list,
//   - TV entries are the TV module's own calendar population, in its own
//     order (#102 parity: the same store call the TV route makes),
//   - year- and month-precision release dates stay out of the calendar
//     (#596: imprecise dates are left out, not placed on the first),
//   - the status rule answers in_library / missing / not_out_yet from the
//     modules' own has-file and missing rules (#638, #510), and leaves out
//     what the rule leaves out — TV specials, movies inside the released
//     rule's availability window, editions whose book sits in the library
//     on another edition,
//   - a movie sits on its earliest #519 date and reports which one,
//   - hidden modules drop out of the cross-module answer (#166),
//   - the music and books metadata refreshes write the new date columns
//     through their real stores — moved dates move, failed lookups keep
//     what is stored, a second run changes nothing,
//   - the composed list parses as the shared response DTO.
//
// The providers are the only stub: anonymous metadata endpoints are the
// network boundary; everything else is real SQL against real rows. The
// container is torn down even on failure.
//
// Requires: a running docker daemon and built workspaces (`npm run build`).
// Usage: npm run verify:calendar-api

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTAINER = 'mediarr-calendar-api-e2e';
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
  console.error(`\nverify:calendar-api: FAILED: ${message}`);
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
for (const artifact of [
  'packages/db/dist/index.js',
  'modules/tv/dist/index.js',
  'modules/movies/dist/index.js',
  'modules/music/dist/index.js',
  'modules/books/dist/index.js',
  'apps/server/dist/calendar/store.js',
  'apps/server/dist/calendar/service.js',
  'apps/server/dist/modules/visibility.js',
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
const { eq } = await import('drizzle-orm');
const { CALENDAR_RESPONSE_DTO } = await import('@mediarr/shared');
const { createTvCalendarStore } = await import('@mediarr/module-tv');
const { MusicMetadataError, createMusicRefreshStore, runMusicMetadataRefresh } = await import(
  '@mediarr/module-music'
);
const { BooksMetadataError, createBooksRefreshStore, runBooksMetadataRefresh } = await import(
  '@mediarr/module-books'
);
const { createCalendarStore } = await import('../apps/server/dist/calendar/store.js');
const { createCalendarService } = await import('../apps/server/dist/calendar/service.js');
const { createModuleVisibilityStore } = await import(
  '../apps/server/dist/modules/visibility.js'
);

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

// ------------------------------------------------------- the seeded library
// Every date is computed against the real UTC day so the window bounds and
// the status rule's today stay exact whenever this script runs.
const NOW = new Date();
function dayOffset(days) {
  const parsed = new Date(NOW);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}
const WINDOW = {
  start: new Date(`${dayOffset(-30)}T00:00:00.000Z`),
  end: new Date(`${dayOffset(30)}T23:59:59.999Z`),
};
const source = createCalendarStore(db);
const service = createCalendarService(source);
async function buildItems(mediaType = null) {
  return service.buildItems({ ...WINDOW, mediaType, now: NOW });
}

step('an empty library answers an empty list');
checkEqual('the empty list is empty', await buildItems(), []);

step('seeding one row per case of the calendar rules');
// TV (#102's population): an unaired episode, a missing one, an owned one,
// and a special the status rule leaves out.
const [series] = await db
  .insert(schema.tvSeries)
  .values({ title: 'E2E Calendar Series' })
  .returning({ id: schema.tvSeries.id });
const [season] = await db
  .insert(schema.tvSeasons)
  .values({ seriesId: series.id, seasonNumber: 1 })
  .returning({ id: schema.tvSeasons.id });
const [specialSeason] = await db
  .insert(schema.tvSeasons)
  .values({ seriesId: series.id, seasonNumber: 0 })
  .returning({ id: schema.tvSeasons.id });
const [epUnaired] = await db
  .insert(schema.tvEpisodes)
  .values({ seasonId: season.id, episodeNumber: '1', title: 'Unaired', airDate: new Date(`${dayOffset(5)}T00:00:00.000Z`) })
  .returning({ id: schema.tvEpisodes.id });
const [epMissing] = await db
  .insert(schema.tvEpisodes)
  .values({ seasonId: season.id, episodeNumber: '2', title: 'Missing', airDate: new Date(`${dayOffset(-5)}T00:00:00.000Z`) })
  .returning({ id: schema.tvEpisodes.id });
const [epOwned] = await db
  .insert(schema.tvEpisodes)
  .values({
    seasonId: season.id,
    episodeNumber: '3',
    title: 'Owned',
    airDate: new Date(`${dayOffset(-10)}T00:00:00.000Z`),
    filePath: '/tv/owned.mp4',
  })
  .returning({ id: schema.tvEpisodes.id });
const [epSpecial] = await db
  .insert(schema.tvEpisodes)
  .values({ seasonId: specialSeason.id, episodeNumber: '1', title: 'Special', airDate: new Date(`${dayOffset(-1)}T00:00:00.000Z`) })
  .returning({ id: schema.tvEpisodes.id });

// Movies (#519's dates): a missing one on its cinema date, a future one,
// an owned one, and one inside the availability window the rule leaves out.
const [movieMissing] = await db
  .insert(schema.movies)
  .values({
    title: 'E2E Movie Missing',
    theatricalReleaseDate: dayOffset(-20),
    digitalReleaseDate: dayOffset(-10),
  })
  .returning({ id: schema.movies.id });
const [movieFuture] = await db
  .insert(schema.movies)
  .values({ title: 'E2E Movie Future', theatricalReleaseDate: dayOffset(20) })
  .returning({ id: schema.movies.id });
const [movieOwned] = await db
  .insert(schema.movies)
  .values({
    title: 'E2E Movie Owned',
    digitalReleaseDate: dayOffset(-10),
    filePath: '/movies/owned.mkv',
  })
  .returning({ id: schema.movies.id });
const [movieInWindow] = await db
  .insert(schema.movies)
  .values({ title: 'E2E Movie Unreleased', theatricalReleaseDate: dayOffset(-3) })
  .returning({ id: schema.movies.id });

// Music (#596's precision): day dates in and out, a year and a month date
// the calendar leaves out.
const [artist] = await db
  .insert(schema.musicArtists)
  .values({ name: 'E2E Artist' })
  .returning({ id: schema.musicArtists.id });
async function insertAlbum(title, date, precision) {
  const [row] = await db
    .insert(schema.musicAlbums)
    .values({ artistId: artist.id, title, firstReleaseDate: date, firstReleasePrecision: precision })
    .returning({ id: schema.musicAlbums.id });
  return row.id;
}
const albumMissing = await insertAlbum('E2E Album Missing', dayOffset(-9), 'day');
const albumOwned = await insertAlbum('E2E Album Owned', dayOffset(-9), 'day');
await db
  .insert(schema.musicTracks)
  .values({ albumId: albumOwned, discNumber: 1, trackNumber: 1, filePath: '/music/track.flac' });
const albumFuture = await insertAlbum('E2E Album Future', dayOffset(10), 'day');
const albumYear = await insertAlbum('E2E Album Year', dayOffset(5), 'year');
const albumMonth = await insertAlbum('E2E Album Month', dayOffset(6), 'month');

// Books (#596's precision): editions in and out, and one whose book sits
// in the library on another edition.
const [author] = await db
  .insert(schema.bookAuthors)
  .values({ name: 'E2E Author' })
  .returning({ id: schema.bookAuthors.id });
const [book] = await db
  .insert(schema.bookBooks)
  .values({ authorId: author.id, title: 'E2E Book' })
  .returning({ id: schema.bookBooks.id });
async function insertEdition(date, precision, filePath = null) {
  const [row] = await db
    .insert(schema.bookEditions)
    .values({ bookId: book.id, publishDate: date, publishPrecision: precision, filePath })
    .returning({ id: schema.bookEditions.id });
  return row.id;
}
const editionFuture = await insertEdition(dayOffset(20), 'day');
const editionOwned = await insertEdition(dayOffset(-25), 'day', '/books/owned.epub');
const editionYear = await insertEdition(dayOffset(1), 'year');
const editionCovered = await insertEdition(dayOffset(-4), 'day');

pass('seeded TV, movies, music and books rows — one per rule case');

// ------------------------------------------------------- the composed list
step('the composed list: statuses, precision, order');
const items = await buildItems();
checkEqual(
  'the list is the seeded titles in date order, imprecise dates and rule-4 exclusions gone',
  items.map((item) => `${item.date}|${item.mediaType}|${item.status}|${item.id}`),
  [
    `${dayOffset(-25)}|book|in_library|${editionOwned}`,
    `${dayOffset(-20)}|movie|missing|${movieMissing.id}`,
    `${dayOffset(-10)}|tv|in_library|${epOwned.id}`,
    `${dayOffset(-10)}|movie|in_library|${movieOwned.id}`,
    `${dayOffset(-9)}|music|missing|${albumMissing}`,
    `${dayOffset(-9)}|music|in_library|${albumOwned}`,
    `${dayOffset(-5)}|tv|missing|${epMissing.id}`,
    `${dayOffset(5)}|tv|not_out_yet|${epUnaired.id}`,
    `${dayOffset(10)}|music|not_out_yet|${albumFuture}`,
    `${dayOffset(20)}|movie|not_out_yet|${movieFuture.id}`,
    `${dayOffset(20)}|book|not_out_yet|${editionFuture}`,
  ],
);
check('year- and month-precision dates stay out of the calendar', !items.some((item) => [albumYear, albumMonth, editionYear].includes(item.id)));
check('the special is out — specials are never missing (#510)', !items.some((item) => item.id === epSpecial.id));
check('the movie inside the availability window is out (#519)', !items.some((item) => item.id === movieInWindow.id));
check('the edition whose book sits in the library elsewhere is out', !items.some((item) => item.id === editionCovered.id));
const movieItem = items.find((item) => item.id === movieMissing.id);
checkEqual(
  'the movie sits on its earliest date and reports which one (#519)',
  { date: movieItem?.date, type: movieItem?.releaseDateType },
  { date: dayOffset(-20), type: 'theatrical' },
);
checkEqual(
  'the composed list parses as the shared response DTO (#596)',
  CALENDAR_RESPONSE_DTO.safeParse({
    start: WINDOW.start.toISOString(),
    end: WINDOW.end.toISOString(),
    items,
  }).success,
  true,
);

step('TV parity: the unified list carries the TV route\'s own population');
const tvStore = createTvCalendarStore(db);
const tvRows = await tvStore.listEpisodesInWindow(WINDOW.start, WINDOW.end);
const calendarTvIds = items.filter((item) => item.mediaType === 'tv').map((item) => item.id);
const storeTvIds = tvRows.map((row) => row.episodeId);
checkEqual(
  'the TV entries are the store\'s rows minus the status rule\'s exclusions, in its order',
  calendarTvIds,
  storeTvIds.filter((id) => id !== epSpecial.id),
);
check('the special is in the store\'s population — the exclusion is the status rule, not the query', storeTvIds.includes(epSpecial.id));

step('a narrowed media type answers only that type');
const musicOnly = await buildItems('music');
checkEqual('music-only lists only albums', musicOnly.map((item) => item.id), [
  albumMissing,
  albumOwned,
  albumFuture,
]);
checkEqual('movie-only lists only movies', (await buildItems('movie')).map((item) => item.id), [
  movieMissing.id,
  movieOwned.id,
  movieFuture.id,
]);

// ---------------------------------------------------------- hidden modules
step('hidden modules drop out of the cross-module answer (#166)');
const visibility = createModuleVisibilityStore(db);
await visibility.setHidden(['music', 'books']);
const withHidden = await buildItems();
checkEqual(
  'the hidden types leave the list',
  withHidden.map((item) => item.mediaType),
  ['movie', 'tv', 'movie', 'tv', 'tv', 'movie'],
);
checkEqual('a narrowed query for a hidden type answers empty', await buildItems('music'), []);
await visibility.setHidden([]);
pass('visibility restored for the steps below');

// ------------------------------------------- the refreshes fill the columns
step('the music and books refreshes write the new columns through real stores');
const refreshArtist = await db
  .insert(schema.musicArtists)
  .values({ name: 'E2E Refresh Artist' })
  .returning({ id: schema.musicArtists.id });
async function insertRefreshAlbum(title, releaseGroupId) {
  const [row] = await db
    .insert(schema.musicAlbums)
    .values({ artistId: refreshArtist[0].id, title, releaseGroupId })
    .returning({ id: schema.musicAlbums.id });
  return row.id;
}
const albumRefresh = await insertRefreshAlbum('E2E Album Refresh', 'group-r1');
const albumRefreshFailed = await insertRefreshAlbum('E2E Album Refresh Failed', 'group-r2');
const refreshAuthor = await db
  .insert(schema.bookAuthors)
  .values({ name: 'E2E Refresh Author' })
  .returning({ id: schema.bookAuthors.id });
const [refreshBook] = await db
  .insert(schema.bookBooks)
  .values({ authorId: refreshAuthor[0].id, title: 'E2E Refresh Book' })
  .returning({ id: schema.bookBooks.id });
const [editionRefreshYear] = await db
  .insert(schema.bookEditions)
  .values({ bookId: refreshBook.id, editionKey: 'OL-R1', publishDate: null })
  .returning({ id: schema.bookEditions.id });
// The edition the books provider fails on: seeded with no date, and the
// failed lookup must leave it that way.
await db
  .insert(schema.bookEditions)
  .values({ bookId: refreshBook.id, editionKey: 'OL-R2', publishDate: null });

let musicMoveDay = dayOffset(10);
const musicProvider = {
  searchArtists: async () => [],
  getArtist: async () => null,
  listReleaseGroups: async () => [],
  getAlbum: async (releaseGroupId) => {
    if (releaseGroupId === 'group-r2') {
      throw new MusicMetadataError('rate_limited');
    }
    return {
      releaseGroupId,
      title: 'E2E Album Refresh',
      disambiguation: null,
      firstReleaseYear: null,
      firstReleaseDate: musicMoveDay,
      coverArtUrl: null,
      releases: [],
    };
  },
  getRelease: async () => null,
};
const booksProvider = {
  searchBooks: async () => [],
  getAuthor: async () => null,
  getWork: async () => null,
  getEdition: async (editionKey) => {
    if (editionKey === 'OL-R2') {
      throw new BooksMetadataError('upstream');
    }
    return {
      editionKey,
      title: 'E2E Refresh Year',
      publishDate: '2012',
      publishers: [],
      isbn10: [],
      isbn13: [],
      coverImageUrl: null,
      workKey: null,
      authors: [],
    };
  },
};

const musicSummary = await runMusicMetadataRefresh(createMusicRefreshStore(db), musicProvider);
checkEqual(
  'the music sweep scans both matched albums and isolates the failed one',
  { ...musicSummary },
  { albumsScanned: 2, albumsRefreshed: 1, albumsFailed: 1, albumsUpdated: 1 },
);
const booksSummary = await runBooksMetadataRefresh(createBooksRefreshStore(db), booksProvider);
checkEqual(
  'the books sweep scans both matched editions',
  { ...booksSummary },
  { editionsScanned: 2, editionsRefreshed: 1, editionsFailed: 1, editionsUpdated: 1 },
);

const storedAlbum = await db
  .select({
    date: schema.musicAlbums.firstReleaseDate,
    precision: schema.musicAlbums.firstReleasePrecision,
  })
  .from(schema.musicAlbums)
  .where(eq(schema.musicAlbums.id, albumRefresh));
checkEqual('the refresh stored the day and its precision', storedAlbum[0], {
  date: musicMoveDay,
  precision: 'day',
});
const storedFailed = await db
  .select({ date: schema.musicAlbums.firstReleaseDate })
  .from(schema.musicAlbums)
  .where(eq(schema.musicAlbums.id, albumRefreshFailed));
checkEqual('the failed album kept no date', storedFailed[0].date, null);
const storedYear = await db
  .select({
    date: schema.bookEditions.publishDate,
    precision: schema.bookEditions.publishPrecision,
  })
  .from(schema.bookEditions)
  .where(eq(schema.bookEditions.id, editionRefreshYear.id));
checkEqual('the year-only publish date kept its precision', storedYear[0], {
  date: '2012-01-01',
  precision: 'year',
});

step('the calendar places what the refresh stored, and leaves the year out');
const refreshedItems = (await buildItems()).filter((item) =>
  [albumRefresh, editionRefreshYear].includes(item.id),
);
checkEqual('only the day-precision refresh row appears', refreshedItems.map((item) => item.id), [albumRefresh]);
checkEqual('and it sits on the stored date', refreshedItems[0].date, musicMoveDay);

step('a moved release date moves with it (#596 acceptance)');
musicMoveDay = dayOffset(15);
await runMusicMetadataRefresh(createMusicRefreshStore(db), musicProvider);
const movedItems = (await buildItems()).filter((item) => item.id === albumRefresh);
checkEqual('the album sits on the moved date', movedItems.map((item) => item.date), [musicMoveDay]);

step('a second run changes nothing');
const summarySecond = await runMusicMetadataRefresh(createMusicRefreshStore(db), musicProvider);
const storedAgain = await db
  .select({
    date: schema.musicAlbums.firstReleaseDate,
    precision: schema.musicAlbums.firstReleasePrecision,
  })
  .from(schema.musicAlbums)
  .where(eq(schema.musicAlbums.id, albumRefresh));
checkEqual('the stored date is unchanged', storedAgain[0], { date: musicMoveDay, precision: 'day' });
checkEqual('the summary counts the same rows again', summarySecond.albumsUpdated, 1);
checkEqual(
  'and the calendar answer is identical',
  (await buildItems()).filter((item) => item.id === albumRefresh).map((item) => item.date),
  [musicMoveDay],
);

cleanup();
console.log(
  '\nverify:calendar-api: PASSED — the #596 cross-module calendar verified against a real Postgres 18: TV parity with the module\'s own calendar store, precision exclusion, the status rule\'s exclusions, hidden modules, and the music/books refreshes filling the new columns (moved dates, failed lookups, second run).',
);
process.exit(0);