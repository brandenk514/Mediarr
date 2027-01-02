import { createDb, runMigrations, schema } from '@mediarr/db';
import { eq } from 'drizzle-orm';
import {
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  connectionOptionsFromUrl,
  createQueue,
  createWorker,
  JOB_NAMES,
  removeRetiredJobs,
} from '@mediarr/queue';
import type { LibraryScanSettings } from '@mediarr/shared';
import {
  createTmdbClient,
  createTvImportStore,
  createTvModule,
  createTvRegradeStore,
  createTvRefreshStore,
  runTvRegrade,
} from '@mediarr/module-tv';
import {
  createMovieImportStore,
  createMovieRegradeStore,
  createMovieRefreshStore,
  createMoviesModule,
  createTmdbMovieClient,
  runMovieRegrade,
} from '@mediarr/module-movies';
import {
  createMusicBrainzClient,
  createMusicImportStore,
  createMusicModule,
  createMusicRegradeStore,
  runMusicRegrade,
} from '@mediarr/module-music';
import {
  createBookRegradeStore,
  createBooksImportStore,
  createBooksModule,
  createOpenLibraryClient,
  runBookRegrade,
} from '@mediarr/module-books';
import {
  audiobookScanUnit,
  createAudiobooksModule,
  createAudnexusClient,
} from '@mediarr/module-audiobooks';
import { createDiscoverModule, createWorkCatalogs } from '@mediarr/module-discover';
import type { ModuleContext } from '@mediarr/module-api';
import { createTmdbTransport } from '@mediarr/tmdb';
import { ConfigValidationError, loadConfig } from './config.js';
import { createApiTrafficMetrics } from './lib/api-traffic.js';
import { createLogger } from './lib/logger.js';
import { createRedisClient, createRequestRedis } from './lib/redis.js';
import { createRedisSessionStore } from './auth/sessions.js';
import { createUnfinishedSignOuts } from './auth/unfinished-sign-outs.js';
import {
  bootstrapAdminUser,
  bootstrapDefaultQualityProfile,
} from './db/bootstrap.js';
import { createEmailService } from './email/service.js';
import { createEmailSettingsStore } from './email/settings.js';
import { createEreaderStore } from './ereaders/store.js';
import { startBookSending } from './ereaders/worker.js';
import { createModuleRegistry } from './modules/registry.js';
import { createModuleVisibilityStore } from './modules/visibility.js';
import { createQualityProfileStore } from './quality-profiles/store.js';
import {
  BOOKS_MODULE,
  MOVIES_MODULE,
  MUSIC_MODULE,
  TV_MODULE,
} from './quality-profiles/modules.js';
import { createApp } from './app.js';
import {
  INDEXER_BOOT_CHECK_JOB,
  INDEXER_HEALTH_INTERVAL_MS,
  runIndexerHealthJob,
} from './jobs/indexer-health.js';
import {
  DOWNLOAD_CLIENT_HEALTH_INTERVAL_MS,
  runDownloadClientHealthCheck,
} from './jobs/download-client-health.js';
import { ROOT_FOLDER_CHECK_INTERVAL_MS, runRootFolderCheck } from './jobs/root-folder-check.js';
import {
  DOWNLOAD_IMPORT_INTERVAL_MS,
  createDownloadImportSweep,
} from './jobs/download-import.js';
import { STATS_SNAPSHOT_INTERVAL_MS, runStatsSnapshot } from './jobs/stats-snapshot.js';
import type { DownloadImportDeps } from './download-import/pipeline.js';
import { createImportLock } from './download-import/lock.js';
import { createBackupService } from './backups/service.js';
import { createBackupJob } from './backups/job.js';
import { createBackupStatusStore } from './backups/status.js';
import { createBackupScheduleStore } from './backups/settings.js';
import {
  bootBackupSchedule,
  syncBackupSchedule as applyBackupSchedule,
} from './backups/schedule.js';
import { createDownloadImportStore } from './download-import/store.js';
import { createDownloadImportSettingsStore } from './download-import/settings.js';
import { createFsOps } from './download-import/fsops.js';
import { createDownloadClientStore } from './download-clients/store.js';
import { createDownloadClientService } from './download-clients/service.js';
import { createDownloadDefaultsStore } from './download-clients/settings.js';
import { startArtwork } from './artwork/worker.js';
import { startFileReading } from './library-details/worker.js';
import { createAddedTitlesRefresh, retryAddedMovies } from './library-identify/added-titles.js';
import { startLibraryIdentify } from './library-identify/worker.js';
import { startMetadataRefresh } from './metadata-refresh/worker.js';
import { createLibraryMatchService } from './library-match/service.js';
import { createLibraryMatchStore } from './library-match/settings.js';
import { createPausableSearches } from './library-match/searches.js';
import { createWorkGate } from './library-match/work-gate.js';
import { syncLibraryScanSchedule } from './library-scan/schedule.js';
import { createLibraryScanSettingsStore } from './library-scan/settings.js';
import { createLibraryScanStore } from './library-scan/store.js';
import { createLibraryFolderWatcher, type LibraryFolderWatcher } from './library-scan/watcher.js';
import { startLibraryScans } from './library-scan/worker.js';
import { createAudiobookSettingsStore } from './audiobooks-scan/settings.js';
import { startAudiobookScans } from './audiobooks-scan/worker.js';
import { createFsGate } from './media-files/fs-gate.js';
import { createMediaFileAccess } from './media-files/access.js';
import { createConversionFolder } from './playback/conversion-folder.js';
import { createConversions } from './playback/conversions.js';
import { createPlaybackSettingsStore } from './playback/settings.js';
import { createRootFolderMonitor } from './root-folders/monitor.js';
import { createRootFolderStore } from './root-folders/store.js';
import { createDownloadGrabStore } from './grabs/store.js';
import { createGrabService } from './grabs/service.js';
import { createTvWantedStore } from './tv-wanted/store.js';
import { createModuleGet } from './wanted-search/get.js';
import { createGetTracker } from './wanted-search/get-tracker.js';
import { createGrabLock } from './wanted-search/grab-lock.js';
import { oneAtATime } from './wanted-search/one-at-a-time.js';
import { startWantedGets } from './wanted-search/worker.js';
import {
  TV_WANTED_SEARCH_INTERVAL_MS,
  runTvWantedSearch,
  tvWantedSweep,
} from './tv-wanted/search.js';
import { createMovieWantedStore } from './movie-wanted/store.js';
import {
  MOVIE_WANTED_SEARCH_INTERVAL_MS,
  runMovieWantedSearch,
  movieWantedSweep,
} from './movie-wanted/search.js';
import { createMusicWantedStore } from './music-wanted/store.js';
import {
  MUSIC_WANTED_SEARCH_INTERVAL_MS,
  runMusicWantedSearch,
  musicWantedSweep,
} from './music-wanted/search.js';
import { createBookWantedStore } from './book-wanted/store.js';
import {
  BOOK_WANTED_SEARCH_INTERVAL_MS,
  runBookWantedSearch,
  bookWantedSweep,
} from './book-wanted/search.js';
import { createEpisodeNamingStore } from './episode-naming/store.js';
import { createMovieNamingStore } from './movie-naming/store.js';
import { createDiscoverSettingsStore } from './discover/settings.js';
import { createMovieSettingsStore } from './movie-settings/store.js';
import { createMusicNamingStore } from './music-naming/store.js';
import { createBookNamingStore } from './book-naming/store.js';
import {
  MOVIE_METADATA_REFRESH_INTERVAL_MS,
  runMovieMetadataRefreshJob,
} from './jobs/movie-metadata-refresh.js';
import {
  TV_METADATA_REFRESH_INTERVAL_MS,
  runTvMetadataRefreshJob,
} from './jobs/tv-metadata-refresh.js';
import { createIndexerStore } from './indexers/store.js';
import { createMagnetResolver } from './indexers/resolver.js';
import { createIndexerSearchService } from './indexers/search.js';
import { createIndexerService } from './indexers/service.js';
import { createIndexerSolverSettingsStore } from './indexers/solver.js';
import { createStatsStore } from './stats/store.js';
import { SERVER_VERSION } from './version.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);
  logger.info({ version: SERVER_VERSION, env: config.nodeEnv }, 'Starting Mediarr server');
  if (config.allowInsecureHttp) {
    logger.warn(
      'ALLOW_INSECURE_HTTP is on: passwords and sessions can be read on the network. Use it only on a network you trust.',
    );
  }

  const db = createDb(config.databaseUrl);
  await runMigrations(db);
  logger.info('Database migrations applied');

  const redis = createRedisClient(config.redisUrl);
  await redis.ping();
  logger.info('Redis connection established');

  await bootstrapAdminUser(db, config, logger);
  // Each module seeds its own default "Any" profile as an is_default row of
  // the shared quality_profiles table (#205; management was #109/#37/#41/#45).
  // The rows are module-scoped, so all four seeds run unconditionally.
  for (const definition of [TV_MODULE, MOVIES_MODULE, MUSIC_MODULE, BOOKS_MODULE]) {
    await bootstrapDefaultQualityProfile(
      createQualityProfileStore(db, definition.moduleId),
      logger,
      definition.allQualities(),
    );
  }

  const connection = connectionOptionsFromUrl(config.redisUrl);
  const queue = createQueue(connection);
  const retiredJobs = await removeRetiredJobs(queue);
  if (retiredJobs > 0) {
    logger.info({ removed: retiredJobs }, 'Removed jobs and schedules of an earlier version');
  }
  // One TMDB transport per process (issue #340): the TV and movies providers
  // ride it for the worker's refresh jobs, the MCP tools and the module
  // routes below, so the key's quota is spent through a single throttle and
  // one shared cache.
  const tmdbTransport = config.tmdbApiKey
    ? createTmdbTransport({ apiKey: config.tmdbApiKey })
    : null;
  const tmdbProvider = tmdbTransport ? createTmdbClient({ transport: tmdbTransport }) : null;
  const movieTmdbProvider = tmdbTransport
    ? createTmdbMovieClient({ transport: tmdbTransport })
    : null;
  // The refresh jobs wait for their turn where a user's lookup is refused, so
  // a busy Discover page never makes them skip a title.
  const refreshTvProvider = tmdbTransport
    ? createTmdbClient({ transport: tmdbTransport.background })
    : null;
  const refreshMovieProvider = tmdbTransport
    ? createTmdbMovieClient({ transport: tmdbTransport.background })
    : null;
  // MusicBrainz and OpenLibrary are anonymous providers (#596): there is no
  // key to configure, so the clients are built unconditionally and the
  // music/books metadata refresh jobs ride them like the TMDB refreshes.
  const musicMetadataProvider = createMusicBrainzClient();
  const booksMetadataProvider = createOpenLibraryClient();
  // Audnexus is anonymous like the other online providers, and so is its
  // one client per process (#410): the metadata routes (#407), the cover
  // routes and the artwork worker below all ask through it, so the
  // throttle and the cache stay the process's.
  const audiobooksMetadataProvider = createAudnexusClient();
  // One indexer store backs both the health sweep (worker) and the module
  // search capability (ModuleContext below); the admin API builds its own
  // instances in app.ts.
  const indexerStore = createIndexerStore(db);
  // The solver settings (#245) — one store backs the worker-side probes
  // and searches; the admin API builds its own in app.ts.
  const indexerSolverSettings = createIndexerSolverSettingsStore(db);
  // Detail-page magnet resolution (#252): one resolver backs the worker's
  // grab services and the wanted sweeps' release filter. It reuses the
  // indexer store and solver settings above, and re-reads both per call,
  // so an edit to either takes effect on the next grab.
  const magnetResolver = createMagnetResolver({
    store: indexerStore,
    solverSettings: indexerSolverSettings,
  });
  const indexerHealthService = createIndexerService({
    store: indexerStore,
    credentialKey: config.credentialKey,
    solverSettings: indexerSolverSettings,
  });
  // One search instance backs both the module capability (ModuleContext
  // below) and the wanted-episode sweep (#29).
  const indexerSearchService = createIndexerSearchService({
    store: indexerStore,
    credentialKey: config.credentialKey,
    solverSettings: indexerSolverSettings,
  });
  // Download import pipeline (issue #32): the worker-side half — the admin
  // API builds its own store/settings instances in app.ts.
  const episodeNamingStore = createEpisodeNamingStore(db);
  const movieNamingStore = createMovieNamingStore(db);
  const musicNamingStore = createMusicNamingStore(db);
  const bookNamingStore = createBookNamingStore(db);
  // One download-client service instance backs the import sweep and the
  // health sweep (#33); the admin API builds its own in app.ts.
  const downloadClientService = createDownloadClientService({
    store: createDownloadClientStore(db),
    credentialKey: config.credentialKey,
    defaultsStore: createDownloadDefaultsStore(db),
  });
  // Grab records (#29): one store backs the import sweep's attribution and
  // the wanted sweep's dedupe.
  const downloadGrabStore = createDownloadGrabStore(db);
  // The worker-side TV grab service (#29) for the wanted-episode sweep —
  // the admin API builds its own in app.ts.
  const tvGrabService = createGrabService({
    moduleId: 'tv',
    grabStore: downloadGrabStore,
    clientService: downloadClientService,
    defaultsStore: createDownloadDefaultsStore(db),
    rootFolderStore: createRootFolderStore(db),
    detailResolver: magnetResolver,
    scopeExists: async (seriesId) => {
      const [row] = await db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.id, seriesId))
        .limit(1);
      return row !== undefined;
    },
  });
  // The worker-side movie grab service (#145) for the wanted-movie sweep —
  // the admin API builds its own in app.ts.
  const movieGrabService = createGrabService({
    moduleId: 'movies',
    grabStore: downloadGrabStore,
    clientService: downloadClientService,
    defaultsStore: createDownloadDefaultsStore(db),
    rootFolderStore: createRootFolderStore(db),
    detailResolver: magnetResolver,
    scopeExists: async (movieId) => {
      const [row] = await db
        .select({ id: schema.movies.id })
        .from(schema.movies)
        .where(eq(schema.movies.id, movieId))
        .limit(1);
      return row !== undefined;
    },
  });
  // The worker-side music grab service (#161) for the wanted-album sweep —
  // the admin API builds its own in app.ts.
  const musicGrabService = createGrabService({
    moduleId: 'music',
    grabStore: downloadGrabStore,
    clientService: downloadClientService,
    defaultsStore: createDownloadDefaultsStore(db),
    rootFolderStore: createRootFolderStore(db),
    detailResolver: magnetResolver,
    scopeExists: async (albumId) => {
      const [row] = await db
        .select({ id: schema.musicAlbums.id })
        .from(schema.musicAlbums)
        .where(eq(schema.musicAlbums.id, albumId))
        .limit(1);
      return row !== undefined;
    },
  });
  // The worker-side book grab service (#176) for the wanted-book sweep —
  // the admin API builds its own in app.ts.
  const bookGrabService = createGrabService({
    moduleId: 'books',
    grabStore: downloadGrabStore,
    clientService: downloadClientService,
    defaultsStore: createDownloadDefaultsStore(db),
    rootFolderStore: createRootFolderStore(db),
    detailResolver: magnetResolver,
    scopeExists: async (bookId) => {
      const [row] = await db
        .select({ id: schema.bookBooks.id })
        .from(schema.bookBooks)
        .where(eq(schema.bookBooks.id, bookId))
        .limit(1);
      return row !== undefined;
    },
  });
  // The worker-side stats rollup writer (#263): the daily snapshot job
  // records the library_stats_daily rows the history endpoint reads. The
  // statistics API builds its own store instance in setup/stats.ts — the
  // store is a stateless closure over the db, like the other shared ones.
  const statsSnapshotStore = createStatsStore(db);
  // Shared with the admin API's manual retry (#281).
  const importLock = createImportLock();
  // The backup engine (#568): the worker creates, the admin API lists,
  // downloads and deletes. One instance backs both halves.
  const backupService = createBackupService({
    backupDir: config.backupDir,
    databaseUrl: config.databaseUrl,
    mediarrVersion: SERVER_VERSION,
    logger,
    db,
  });
  // The last attempt's outcome, stored so the 202's silence after a failure
  // stays visible (#568); the status API returns it for #570/#571.
  const backupStatus = createBackupStatusStore(db);
  // The schedule settings and the last-scheduled-run marker (#570): the
  // settings row is the source of truth for the job scheduler, and the
  // marker tells the boot catch-up whether a slot came due while Mediarr
  // was off.
  const backupScheduleStore = createBackupScheduleStore(db);
  // A backup interrupted by a restart leaves a .partial dump or a manifest
  // whose dump never landed; sweep before serving (#568). A dump WITH its
  // final name is always complete and survives — that is what a restore
  // copied back from another machine looks like (#569). A missing or
  // unwritable directory must not block startup (#568).
  const sweptBackups = await backupService.cleanupPartials();
  if (sweptBackups > 0) {
    logger.warn({ removed: sweptBackups }, 'Removed interrupted backup leftovers');
  }
  // One gate and one monitor per process (#604): the threads they hand out and
  // the states they remember only mean something when everybody shares them.
  // The gate is shared further than the monitor: the storage collector (#513)
  // measures the root folders through the same instance.
  const fsGate = createFsGate();
  const rootFolderMonitor = createRootFolderMonitor({ gate: fsGate });
  // Built further down, once the scans' trigger exists (#647); the closures
  // below read it at call time, long after startup — and the initial root
  // folder check may run before it exists, so this cannot be a const there.
  // eslint-disable-next-line prefer-const -- the one assignment sits a few hundred lines below, behind the scans' trigger
  let libraryWatcher: LibraryFolderWatcher | undefined;
  const checkRootFolders = async () => {
    const summary = await runRootFolderCheck(createRootFolderStore(db), rootFolderMonitor, logger);
    logger.info(summary, 'Root folder check completed');
    // The five-minute check is also the watcher's reconcile heartbeat
    // (#647): a folder that comes back on a remount is watched again within
    // one cycle, without a restart. The settings and the root-folder saves
    // reconcile it sooner.
    await libraryWatcher?.sync().catch((error: unknown) => {
      logger.warn({ err: error, code: 'watch_sync_failed' }, 'The media folder watcher could not reconcile');
    });
  };
  const downloadImportDeps: DownloadImportDeps = {
    importLock,
    clientService: downloadClientService,
    importStore: createDownloadImportStore(db),
    settingsStore: createDownloadImportSettingsStore(db),
    rootFolderStore: createRootFolderStore(db),
    rootFolderMonitor,
    namingFormats: {
      tv: () => episodeNamingStore.getFormat(),
      movies: () => movieNamingStore.getFormat(),
      music: () => musicNamingStore.getFormat(),
      books: () => bookNamingStore.getFormat(),
    },
    fsOps: createFsOps(),
    grabStore: downloadGrabStore,
    // #639: the rows placed files link to, the library_files recording of
    // them, and the folder-scan trigger. The trigger belongs to
    // libraryScans, built further down — the closure reads it at job time,
    // long after startup.
    linkStores: {
      tv: createTvImportStore(db),
      movies: createMovieImportStore(db),
      music: createMusicImportStore(db),
      books: createBooksImportStore(db),
    },
    libraryFiles: createLibraryScanStore(db),
    scanFolder: (rootFolderId, folder) => libraryScans.trigger.scanFolder(rootFolderId, folder),
    // #647: the placement is the import's own write — the watcher must not
    // start a second scan of the folder it landed in.
    noteOwnWrite: async (path) => {
      await libraryWatcher?.noteWrite(path);
    },
  };
  const downloadImportSweep = createDownloadImportSweep(downloadImportDeps, logger);
  // One of each for the sweeps and Get (#595), which must know of each other.
  const wantedShared = { grabLock: createGrabLock(), getTracker: createGetTracker() };
  const tvWantedSearchDeps = {
    ...wantedShared,
    wantedStore: createTvWantedStore(db),
    grabStore: downloadGrabStore,
    grabService: tvGrabService,
    detailResolver: magnetResolver,
    indexerSearch: indexerSearchService,
    indexerStore,
    profileStore: createQualityProfileStore(db, 'tv'),
  };
  const movieWantedSearchDeps = {
    ...wantedShared,
    wantedStore: createMovieWantedStore(db),
    grabStore: downloadGrabStore,
    grabService: movieGrabService,
    detailResolver: magnetResolver,
    indexerSearch: indexerSearchService,
    indexerStore,
    profileStore: createQualityProfileStore(db, 'movies'),
  };
  const musicWantedSearchDeps = {
    ...wantedShared,
    wantedStore: createMusicWantedStore(db),
    grabStore: downloadGrabStore,
    grabService: musicGrabService,
    detailResolver: magnetResolver,
    indexerSearch: indexerSearchService,
    indexerStore,
    profileStore: createQualityProfileStore(db, 'music'),
  };
  const bookWantedSearchDeps = {
    ...wantedShared,
    wantedStore: createBookWantedStore(db),
    grabStore: downloadGrabStore,
    grabService: bookGrabService,
    detailResolver: magnetResolver,
    indexerSearch: indexerSearchService,
    indexerStore,
    profileStore: createQualityProfileStore(db, 'books'),
  };
  // Until an older library is matched to the media folders (#648), nothing is
  // searched for; the jobs ask at every run.
  const libraryMatchStore = createLibraryMatchStore(db);
  const workGate = createWorkGate();
  const searches = createPausableSearches({
    store: libraryMatchStore,
    gate: workGate,
    rootFolders: createRootFolderStore(db),
    logger,
  });
  const worker = createWorker(connection, {
    // The outcome outlives the job: every attempt is recorded as the last
    // backup result in settings (#568), so the API can show a failure that
    // only ever answered 202. The schedule store (#570) feeds the retention
    // count and the last-scheduled-run marker.
    [JOB_NAMES.backupCreate]: createBackupJob({
      service: backupService,
      status: backupStatus,
      scheduleStore: backupScheduleStore,
      logger,
    }),
    [JOB_NAMES.indexerHealth]: async (job) => {
      const sweep = await runIndexerHealthJob(
        job.data,
        indexerHealthService,
        (data, opts) => queue.add(JOB_NAMES.indexerHealth, data, opts),
        logger,
      );
      logger.info(sweep, 'Indexer health sweep completed');
    },
    [JOB_NAMES.downloadClientHealth]: async () => {
      const sweep = await runDownloadClientHealthCheck(downloadClientService, logger);
      logger.info(sweep, 'Download client health sweep completed');
    },
    [JOB_NAMES.rootFolderCheck]: checkRootFolders,
    [JOB_NAMES.downloadImport]: async () => {
      const summary = await downloadImportSweep();
      if (summary === null) {
        logger.info('Download import sweep skipped: the previous one is still running');
        return;
      }
      logger.info(summary, 'Download import sweep completed');
    },
    [JOB_NAMES.statsSnapshot]: async () => {
      const summary = await runStatsSnapshot({ store: statsSnapshotStore });
      logger.info(summary, 'Stats snapshot completed');
    },
    [JOB_NAMES.tvWantedSearch]: oneAtATime(
      searches.search('tv', async () => {
        const summary = await runTvWantedSearch(tvWantedSearchDeps, logger);
        logger.info(summary, 'TV wanted-episode search completed');
      }),
    ),
    [JOB_NAMES.movieWantedSearch]: oneAtATime(
      searches.search('movies', async () => {
        const summary = await runMovieWantedSearch(movieWantedSearchDeps, logger);
        logger.info(summary, 'Movie wanted search completed');
      }),
    ),
    [JOB_NAMES.musicWantedSearch]: oneAtATime(
      searches.search('music', async () => {
        const summary = await runMusicWantedSearch(musicWantedSearchDeps, logger);
        logger.info(summary, 'Music wanted search completed');
      }),
    ),
    [JOB_NAMES.booksWantedSearch]: oneAtATime(
      searches.search('books', async () => {
        const summary = await runBookWantedSearch(bookWantedSearchDeps, logger);
        logger.info(summary, 'Books wanted search completed');
      }),
    ),
    [JOB_NAMES.movieMetadataRefresh]: async (job) => {
      const result = await runMovieMetadataRefreshJob(
        createMovieRefreshStore(db),
        refreshMovieProvider,
        // Read per run (#519): a release-date-country change applies to
        // the next refresh without a restart.
        createMovieSettingsStore(db),
        job.data as { withoutDetails?: boolean } | undefined,
        () =>
          retryAddedMovies(async (jobName, data, opts) =>
            String((await queue.add(jobName, data, opts)).id),
          ),
      );
      if (result.status === 'refreshed') {
        logger.info(result.summary, 'Movie metadata refresh completed');
      } else {
        logger.warn('Movie metadata refresh skipped: provider not configured');
      }
    },
    [JOB_NAMES.tvRegrade]: async () => {
      const summary = await runTvRegrade(createTvRegradeStore(db));
      logger.info(summary, 'TV re-grade completed');
    },
    [JOB_NAMES.movieRegrade]: async () => {
      const summary = await runMovieRegrade(createMovieRegradeStore(db));
      logger.info(summary, 'Movie re-grade completed');
    },
    [JOB_NAMES.musicRegrade]: async () => {
      const summary = await runMusicRegrade(createMusicRegradeStore(db));
      logger.info(summary, 'Music re-grade completed');
    },
    [JOB_NAMES.booksRegrade]: async () => {
      const summary = await runBookRegrade(createBookRegradeStore(db));
      logger.info(summary, 'Books re-grade completed');
    },
    [JOB_NAMES.tvMetadataRefresh]: async () => {
      const result = await runTvMetadataRefreshJob(createTvRefreshStore(db), refreshTvProvider);
      if (result.status === 'refreshed') {
        logger.info(result.summary, 'TV metadata refresh completed');
      } else {
        logger.warn('TV metadata refresh skipped: provider not configured');
      }
    },
  });
  // Failed jobs leave no trace without listeners (#288) — scheduled jobs are
  // removed from Redis on failure, so the log is the only record.
  attachJobFailureLogging(worker, logger);
  // Per-job-name outcomes (#514): the queue's own completed/failed counts
  // stay at zero under removeOnComplete/removeOnFail (#289), so the
  // worker's events feed the Redis counters the system stats read. Best
  // effort — a Redis fault here costs the stats a record, never a job.
  attachJobOutcomeRecording(worker, { redis, logger });
  // BullMQ 6 job schedulers are idempotent by id: restarting Mediarr updates
  // the existing schedule instead of stacking duplicates. Only a new or
  // re-timed scheduler runs its first job right away; an unchanged one keeps
  // its pending slot, so a restart alone waits out the rest of the interval.
  // Indexer health sweep (issue #79); manual trigger: POST /indexers/:id/test.
  await queue.upsertJobScheduler(
    JOB_NAMES.indexerHealth,
    { every: INDEXER_HEALTH_INTERVAL_MS },
    {
      name: JOB_NAMES.indexerHealth,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // An hour is too long to show pre-restart outcomes (say, after fixing the
  // container's network), so boot requests its own check.
  await queue.add(
    JOB_NAMES.indexerHealth,
    INDEXER_BOOT_CHECK_JOB.data,
    INDEXER_BOOT_CHECK_JOB.opts,
  );
  // Download-client health sweep (#33 — the sweep #30 deferred): same
  // cadence and posture; manual trigger: POST /download-clients/:id/test.
  await queue.upsertJobScheduler(
    JOB_NAMES.downloadClientHealth,
    { every: DOWNLOAD_CLIENT_HEALTH_INTERVAL_MS },
    {
      name: JOB_NAMES.downloadClientHealth,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Root folder check (#604): a disk can go away, or turn read-only, long
  // after the folder was saved.
  await queue.upsertJobScheduler(
    JOB_NAMES.rootFolderCheck,
    { every: ROOT_FOLDER_CHECK_INTERVAL_MS },
    {
      name: JOB_NAMES.rootFolderCheck,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // The states live in memory, so a restart checks right away. Not awaited:
  // a drive that does not answer must not hold up the start.
  checkRootFolders().catch(() => {
    logger.warn({ code: 'internal_error' }, 'Root folder check at startup failed');
  });
  // Download import sweep (#32): checks every configured client for
  // completed torrents and places their files into the module root folders;
  // manual trigger: POST /download-imports/sweep.
  await queue.upsertJobScheduler(
    JOB_NAMES.downloadImport,
    { every: DOWNLOAD_IMPORT_INTERVAL_MS },
    {
      name: JOB_NAMES.downloadImport,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Daily library-stats rollup (#263): one library_stats_daily row per
  // module for the current UTC day, plus the most recent recorded day's
  // grabbed figures completed. History only — the current stats stay
  // live-computed behind /stats/overview and /stats/:module.
  await queue.upsertJobScheduler(
    JOB_NAMES.statsSnapshot,
    { every: STATS_SNAPSHOT_INTERVAL_MS },
    {
      name: JOB_NAMES.statsSnapshot,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Wanted-episode auto-search (#29): searches missing episodes through the
  // indexer fan-out and auto-grabs compliant releases; the per-sweep budget
  // bounds the indexer load.
  await queue.upsertJobScheduler(
    JOB_NAMES.tvWantedSearch,
    { every: TV_WANTED_SEARCH_INTERVAL_MS },
    {
      name: JOB_NAMES.tvWantedSearch,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Wanted-movie auto-search (#145): the movie-side mirror — searches
  // missing movies through the indexer fan-out and auto-grabs compliant
  // releases; same cadence and budget posture as the episode sweep.
  await queue.upsertJobScheduler(
    JOB_NAMES.movieWantedSearch,
    { every: MOVIE_WANTED_SEARCH_INTERVAL_MS },
    {
      name: JOB_NAMES.movieWantedSearch,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Wanted-album auto-search (#161): the music-side mirror — searches
  // incomplete albums through the indexer fan-out and auto-grabs releases
  // that name both artist and album; same cadence and budget posture.
  await queue.upsertJobScheduler(
    JOB_NAMES.musicWantedSearch,
    { every: MUSIC_WANTED_SEARCH_INTERVAL_MS },
    {
      name: JOB_NAMES.musicWantedSearch,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Wanted-book auto-search (#176): the books-side mirror — searches
  // missing books through the indexer fan-out and auto-grabs releases
  // that name both author and book title; same cadence and budget posture.
  await queue.upsertJobScheduler(
    JOB_NAMES.booksWantedSearch,
    { every: BOOK_WANTED_SEARCH_INTERVAL_MS },
    {
      name: JOB_NAMES.booksWantedSearch,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Daily future-episode metadata refresh (issue #103); only worth scheduling
  // when a provider is configured. Manual trigger: POST /tv/metadata/refresh.
  if (tmdbProvider !== null) {
    await queue.upsertJobScheduler(
      JOB_NAMES.tvMetadataRefresh,
      { every: TV_METADATA_REFRESH_INTERVAL_MS },
      {
        name: JOB_NAMES.tvMetadataRefresh,
        data: {},
        opts: { removeOnComplete: true, removeOnFail: true },
      },
    );
  }
  // Daily movie metadata refresh (#586 review): the movie counterpart of
  // the TV sweep — as a new scheduler it runs its first job right away on
  // boot, which is the one post-upgrade refresh that fills existing
  // movies' wide backdrops, and the cadence keeps the column filled after
  // that. Only worth scheduling when a provider is configured. Manual
  // trigger: POST /movies/metadata/refresh.
  if (movieTmdbProvider !== null) {
    await queue.upsertJobScheduler(
      JOB_NAMES.movieMetadataRefresh,
      { every: MOVIE_METADATA_REFRESH_INTERVAL_MS },
      {
        name: JOB_NAMES.movieMetadataRefresh,
        data: {},
        opts: { removeOnComplete: true, removeOnFail: true },
      },
    );
  }
  // The backup schedule (#570): the settings row is the source of truth and
  // Redis holds only the BullMQ job scheduler. Reconciling on every boot
  // keeps a disabled or re-timed schedule from leaving an old slot behind,
  // and a slot that came due while Mediarr was off runs once here as a
  // catch-up.
  await bootBackupSchedule({
    store: backupScheduleStore,
    sync: (schedule) => applyBackupSchedule(queue, schedule),
    enqueueJob: async (jobName, data, opts) => String((await queue.add(jobName, data, opts)).id),
    logger,
  });
  // Reading what is inside the media files (#605), on a queue of its own too.
  const fileReading = await startFileReading({ db, redis, connection, gate: fsGate, logger });
  // Finding covers (#644), after the files have their titles.
  const artwork = await startArtwork({
    db,
    redis,
    connection,
    gate: fsGate,
    folder: config.artworkDir,
    booksMetadataProvider,
    audiobooksMetadataProvider,
    audiobookSettings: createAudiobookSettingsStore(db),
    logger,
  });
  // The music and books metadata refreshes (#596 review) get a queue and
  // worker of their own: on the shared worker's two slots a large-library
  // sweep ran for hours every day and held up every other job behind it.
  // The process's provider instances ride along, so the throttle and cache
  // stay shared with the module routes and the MCP tools.
  const metadataRefresh = await startMetadataRefresh({
    db,
    redis,
    connection,
    musicMetadataProvider,
    booksMetadataProvider,
    onAlbumsMatched: artwork.start,
    logger,
  });
  // Identification of the files in the root folders (#640, #641, #643):
  // the movie, TV and book rules from the modules, the NFO, name and ebook
  // rules here, on a queue of its own. It rides the background transport
  // (#687 review): a background job waits for its turn where a user's lookup
  // is refused, and one refusal would end the run (#687 review point 10) —
  // the foreground client would take places away from the Discover page and
  // the module routes.
  const libraryIdentify = await startLibraryIdentify({
    db,
    redis,
    connection,
    gate: fsGate,
    metadataProvider: refreshMovieProvider,
    tvMetadataProvider: refreshTvProvider,
    // The books provider (#643) is the refresh's own instance: the
    // throttle and the cache stay shared with the module routes and the
    // MCP tools, the way the movie and TV providers ride along.
    booksMetadataProvider,
    onFinished: artwork.start,
    workGate,
    onTitlesAdded: createAddedTitlesRefresh({
      enqueueJob: async (jobName, data, opts) =>
        String((await queue.add(jobName, data, opts)).id),
      enqueueMetadataRefreshJob: metadataRefresh.enqueue,
    }),
    logger,
  });
  // The audiobook grouping (#404) and the metadata read that follows it
  // (#405): its own queue and worker too — grouping a whole library writes
  // the module's rows for every book it finds, and the shared worker's two
  // slots must not hold up health checks behind it. It walks no folder:
  // the library scans record the files, and this groups their rows and
  // reads each book's metadata, so it follows scans of audiobook folders
  // only (#404 review) — a scan of another medium has no books to regroup,
  // and the grouping reads every book's rows.
  const audiobookScans = await startAudiobookScans({
    db,
    redis,
    connection,
    monitor: rootFolderMonitor,
    logger,
    gate: fsGate,
  });
  const rootFolderStore = createRootFolderStore(db);
  // Scans of the media folders (#637) have a queue and worker of their own.
  const libraryScans = await startLibraryScans({
    db,
    redis,
    connection,
    gate: fsGate,
    monitor: rootFolderMonitor,
    logger,
    onScanned: async (request) => {
      await fileReading.start();
      // A scan may have added the files identification settles (#640).
      await libraryIdentify.start();
      // The audiobook grouping follows scans of audiobook folders only
      // (#404 review): it reads every book's rows, so a scan of another
      // medium running it spent the library's time for nothing.
      const folder = await rootFolderStore.getById(request.rootFolderId);
      if (folder?.moduleId === 'audiobooks') {
        await audiobookScans.start();
      }
    },
  });
  // The schedule and the watching settings (#647): one row for every media
  // type, the source of truth for the Redis scheduler and the folder
  // watcher, the way the backup schedule's is (#570).
  const libraryScanSettings = createLibraryScanSettingsStore(db);
  // Watching the media folders (#647): the folder that changed is re-scanned
  // once it has been quiet for a while. The schedule is what keeps the
  // library up to date when file events do not arrive (NFS, SMB, Docker).
  libraryWatcher = createLibraryFolderWatcher({
    gate: fsGate,
    rootFolders: rootFolderStore,
    trigger: libraryScans.trigger,
    logger,
    // An audiobook's folders belong together: any change below a book scans
    // the book, the way its grouping treats the discs (#406 — the first
    // scan-unit rule, on #647's hook).
    scanUnits: { audiobooks: audiobookScanUnit },
  });
  const syncLibraryScanSettings = async (settings: LibraryScanSettings): Promise<void> => {
    // The scheduler is answered for — a Redis failure here is the caller's
    // to see, and the next boot re-applies the settings (#570's posture).
    // The watcher's first pass over a large library takes as long as it
    // takes, so it runs behind the reply (#647).
    await syncLibraryScanSchedule(libraryScans.queue, settings);
    void libraryWatcher
      ?.setEnabled(settings.watch.enabled)
      .catch((error: unknown) => {
        logger.warn(
          { err: error, code: 'watch_start_failed' },
          'The media folder watcher could not start',
        );
      });
  };
  // Boot (#647): re-apply the scheduler from the settings — a queue that is
  // down warns and waits for the next boot or settings change — and start
  // the watching behind startup, which must not wait for a first pass over
  // a large library.
  try {
    await syncLibraryScanSettings(await libraryScanSettings.getSettings());
  } catch (error) {
    logger.warn(
      { err: error, code: 'library_scan_schedule_unsynced' },
      'Could not re-apply the library scan schedule',
    );
  }
  // Get, Upgrade and Get all (#595) have a queue and worker of their own as well.
  const bookSending = startBookSending({
    store: createEreaderStore(db),
    email: createEmailService({
      store: createEmailSettingsStore(db),
      credentialKey: config.credentialKey,
    }),
    access: createMediaFileAccess({ rootFolderStore: createRootFolderStore(db), gate: fsGate }),
    redis,
    connection,
    logger,
  });
  const wantedGets = startWantedGets({
    modules: {
      tv: createModuleGet(tvWantedSweep(tvWantedSearchDeps), tvWantedSearchDeps, logger),
      movies: createModuleGet(
        movieWantedSweep(movieWantedSearchDeps),
        movieWantedSearchDeps,
        logger,
      ),
      music: createModuleGet(
        musicWantedSweep(musicWantedSearchDeps),
        musicWantedSearchDeps,
        logger,
      ),
      books: createModuleGet(bookWantedSweep(bookWantedSearchDeps), bookWantedSearchDeps, logger),
    },
    sweepQueue: queue,
    whyNoSearch: searches.whyNoSearch,
    redis,
    connection,
    logger,
  });
  const libraryMatch = createLibraryMatchService({
    db,
    store: libraryMatchStore,
    gate: workGate,
    rootFolders: rootFolderStore,
    monitor: rootFolderMonitor,
    scans: createLibraryScanStore(db),
    control: libraryScans.control,
    async onMatched() {
      logger.info('Library matched to the media folders');
      // Files that got no title by their path may get one now that its place is free.
      await libraryIdentify.start();
      await artwork.start();
    },
  });
  logger.info('Queue worker started');

  const registry = createModuleRegistry();
  registry.register(createTvModule({ metadataProvider: tmdbProvider ?? undefined }));
  registry.register(createMoviesModule({ metadataProvider: movieTmdbProvider ?? undefined }));
  // The anonymous providers (#596) are built with the other providers above;
  // the throttle lives in the client, so the module routes and the MCP tools
  // (#217) share one instance of each.
  registry.register(createMusicModule({ metadataProvider: musicMetadataProvider }));
  registry.register(createBooksModule({ metadataProvider: booksMetadataProvider }));
  // The audiobooks module's read surface (#411): the library browse,
  // search and filter API. The scan and the provider wiring (#404/#407)
  // run from the server's setup, not from the module.
  registry.register(
    createAudiobooksModule({
      listener: ({ session }) => (session === undefined ? null : { userId: session.userId }),
    }),
  );
  const discoverSettings = createDiscoverSettingsStore(db);
  registry.register(
    createDiscoverModule({
      transport: tmdbTransport ?? undefined,
      // The same clients again: a second one would double the rate (#616).
      works: createWorkCatalogs({ music: musicMetadataProvider, books: booksMetadataProvider }),
      hiddenModules: () => createModuleVisibilityStore(db).getHidden(),
      settings: ({ session }) => discoverSettings.forUser(session?.userId),
    }),
  );

  const moduleCtx: ModuleContext = {
    db,
    logger: {
      info: (msg) => logger.info(msg),
      warn: (msg) => logger.warn(msg),
      error: (msg) => logger.error(msg),
    },
    enqueueJob: async (jobName, data) => {
      // Ephemeral like every scheduled job (#289): no module reads job
      // state back, and finished jobs must not pile up in Redis.
      const job = await queue.add(jobName, data, {
        removeOnComplete: true,
        removeOnFail: true,
      });
      return String(job.id);
    },
    // Indexer search fan-out for modules (issue #78): the in-process
    // equivalent of Prowlarr's app sync. The same instance backs the
    // wanted-episode sweep (#29); the admin API routes build their own.
    indexerSearch: indexerSearchService,
  };
  await registry.startup(moduleCtx);

  // Before anyone can use a session that should have ended.
  await createUnfinishedSignOuts(db, logger).finish(redis);
  const requestRedis = createRequestRedis(redis);
  const store = createRedisSessionStore(requestRedis);
  const startedAt = Date.now();
  const conversions = createConversions({
    folder: createConversionFolder(config.conversionDir, logger),
    access: createMediaFileAccess({ rootFolderStore: createRootFolderStore(db), gate: fsGate }),
    settings: createPlaybackSettingsStore(db),
    logger,
  });
  // However the server ends, nothing goes on converting for nobody.
  process.once('exit', () => conversions.stopAll());
  // One traffic-aggregates instance per process (#266): the middleware
  // counts every request beside the access log, the system stats read it.
  const apiTraffic = createApiTrafficMetrics();
  const app = createApp({
    db,
    redis: requestRedis,
    store,
    config,
    logger,
    registry,
    moduleCtx,
    metadataProviders: {
      tvMetadataProvider: tmdbProvider,
      movieMetadataProvider: movieTmdbProvider,
      musicMetadataProvider,
      booksMetadataProvider,
    },
    audiobooksMetadataProvider,
    startedAt,
    queues: [
      queue,
      libraryScans.queue,
      audiobookScans.queue,
      fileReading.queue,
      libraryIdentify.queue,
      artwork.queue,
      metadataRefresh.queue,
      wantedGets.queue,
      bookSending.queue,
    ],
    apiTraffic,
    importLock,
    rootFolderMonitor,
    libraryScanTrigger: libraryScans.trigger,
    libraryScanControl: libraryScans.control,
    libraryMatch,
    startLibraryIdentify: libraryIdentify.start,
    startArtwork: artwork.start,
    libraryWatcher,
    syncLibraryScanSettings,
    fsGate,
    conversions,
    wantedGets: wantedGets.gets,
    bookSending,
    backupService,
    backupStatus,
    backupSchedule: backupScheduleStore,
    syncBackupSchedule: (schedule) => applyBackupSchedule(queue, schedule),
    // The manual music/books refresh triggers ride the dedicated queue
    // (#596 review), not the shared one — a manual sweep is as long as the
    // scheduled one.
    enqueueMetadataRefreshJob: metadataRefresh.enqueue,
    enqueueJob: async (jobName, data, opts) => {
      const job = await queue.add(jobName, data, opts);
      return String(job.id);
    },
  });

  const server = app.listen(config.port, () => {
    logger.info({ port: config.port }, `Mediarr server listening on port ${config.port}`);
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Shutting down');
    server.close();
    // The watcher stops first (#647): no new scan is queued while the scans
    // close, and the shutdown leaves nothing watching a media folder.
    await libraryWatcher?.close();
    // The metadata refresh aborts first (#596 review): its worker stops a
    // running sweep between two titles instead of letting it hold the
    // process through the whole run — Docker kills it after ten seconds.
    await Promise.all([
      metadataRefresh.close(),
      worker.close(),
      libraryScans.close(),
      wantedGets.close(),
      bookSending.close(),
    ]);
    // After the scans, which start them when they end.
    await Promise.all([fileReading.close(), libraryIdentify.close(), audiobookScans.close()]);
    await artwork.close();
    await queue.close();
    await redis.quit();
    await db.$client.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  if (error instanceof ConfigValidationError) {
    // loadConfig throws before main() builds its logger, so build one here
    // at a fixed level — a startup failure must print whatever LOG_LEVEL
    // says (createLogger reads only logLevel; nodeEnv is inert). The
    // problems are hand-written constant hints, never env values (see
    // fixHintFor in config.ts), but they ride an env-derived error object:
    // console sinks trip CodeQL's js/clear-text-logging on exactly that,
    // while the pino logger the server logs through does not.
    const startupLogger = createLogger({ logLevel: 'info', nodeEnv: 'production' });
    startupLogger.error(
      { problems: error.problems },
      'Fatal startup error: invalid environment configuration. ' +
        'Fix the listed variables and restart (see docs/configuration.md).',
    );
    process.exit(1);
  }
  // Deliberately does not log the error object: env-derived values (connection
  // strings, credentials) can flow into error messages. The structured logs
  // above already show the last successful startup step, which localizes the
  // failure to a subsystem.
  console.error(
    'Fatal startup error. Check configuration (see README.md), database, and Redis connectivity — the logs above show the last successful startup step.',
  );
  process.exit(1);
});