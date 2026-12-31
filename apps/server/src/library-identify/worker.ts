import {
  createBookIdentifyStore,
  identifyBookFile,
  type BookFileEvidence,
  type BooksMetadataProvider,
} from '@mediarr/module-books';
import { createMusicIdentifyStore, createMusicIdentifier } from '@mediarr/module-music';
import {
  createMovieImportStore,
  identifyMovieFile,
  promoteSurvivingVersions,
  type MovieFileEvidence,
  type MovieMetadataProvider,
} from '@mediarr/module-movies';
import {
  createTvIdentifier,
  createTvIdentifyStore,
  type TvIdentifyProvider,
} from '@mediarr/module-tv';
import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import {
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  createQueue,
  createWorker,
  describeJobFailure,
  JOB_NAMES,
  LIBRARY_IDENTIFY_QUEUE_NAME,
  type connectionOptionsFromUrl,
} from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import { createMediaFileAccess } from '../media-files/access.js';
import type { WorkGate } from '../library-source/work-gate.js';
import type { FsGate } from '../media-files/fs-gate.js';
import { createProbe } from '../library-details/ffprobe.js';
import { createFileReader } from '../library-details/reader.js';
import { createFileDetailsStore } from '../library-details/store.js';
import { createRootFolderStore } from '../root-folders/store.js';
import type { AddedTitlesModule } from './added-titles.js';
import { createBookReader } from './book-reader.js';
import { runLibraryIdentify } from './job.js';
import { createMusicReader } from './music-reader.js';
import { parseSeriesIds } from './names.js';
import { createNfoReader, createSeriesNfoReader } from './nfo-reader.js';
import { createLibraryIdentifyStore } from './store.js';

/** Finds what an earlier run left waiting (#640): the provider was down, or files came with a manual scan. */
const INTERVAL_MS = 6 * 60 * 60 * 1000;
/** After a run that ended early because the provider did not answer. */
const RETRY_MS = 10 * 60 * 1000;
/** Set while new titles wait for their details, so that a restart does not forget them (#641). */
const refreshDueKey = (module: AddedTitlesModule) => `library-identify:${module}-refresh-due`;

export interface LibraryIdentify {
  /** For the system stats, which count the jobs of every queue. */
  queue: ReturnType<typeof createQueue>;
  /** Identifies the files that are new or unsettled; a failure is logged, not thrown. */
  start(): Promise<void>;
  /** Ends a running job instead of waiting for it. */
  close(): Promise<void>;
}

/**
 * The queue and worker for file identification (M25, issue #640), apart from
 * the shared ones like the scans (#637) and the file reading (#605): it can
 * take a while — every unsettled file is a provider call at worst — and the
 * shared worker runs two jobs at a time.
 */
export async function startLibraryIdentify({
  db,
  redis,
  connection,
  gate,
  metadataProvider,
  tvMetadataProvider,
  booksMetadataProvider,
  onTitlesAdded,
  onFinished,
  workGate,
  logger,
}: {
  db: MediarrDb;
  redis: Redis;
  connection: ReturnType<typeof connectionOptionsFromUrl>;
  gate: FsGate;
  /** Null without a TMDB API key (#640): files are created from their names then. */
  metadataProvider: MovieMetadataProvider | null;
  /** The same for TV (#641). */
  tvMetadataProvider: TvIdentifyProvider | null;
  /** The books provider (#643): OpenLibrary — always present, it needs no key. */
  booksMetadataProvider: BooksMetadataProvider;
  /** Once titles were added, whose details are still to be filled in. */
  onTitlesAdded: Record<AddedTitlesModule, () => Promise<unknown>>;
  /** After every run: files may have a title now, whose cover is still to be found (#644). */
  onFinished: () => Promise<void>;
  /** The switch of the library's source (#646) waits for a run to end, and a run for the switch. */
  workGate: Pick<WorkGate, 'run'>;
  logger: Logger;
}): Promise<LibraryIdentify> {
  const store = createLibraryIdentifyStore(db);
  const movies = createMovieImportStore(db);
  const movieIdentify = (evidence: MovieFileEvidence) =>
    identifyMovieFile({ store: movies, metadataProvider }, evidence);
  const access = createMediaFileAccess({ rootFolderStore: createRootFolderStore(db), gate });
  const readNfo = createNfoReader({ access, store, logger });
  const tv = createTvIdentifyStore(db);
  const readSeriesNfo = createSeriesNfoReader({ access, logger });
  // The book rules carry no run state (#643): one instance for every run,
  // the way the movie rules are. The reader gets the store for the
  // metadata.opf rule: the sidecar is read only when the folder holds one
  // book (#687's movie.nfo rule, #643 review).
  const books = createBookIdentifyStore(db);
  const readBook = createBookReader({ access, logger, store });
  const bookIdentify = (evidence: BookFileEvidence) =>
    identifyBookFile({ store: books, provider: booksMetadataProvider }, evidence);
  // The music rules carry no provider (#642): files settle from tags and
  // folders alone, and the ids follow in the metadata refresh's
  // release-group backfill sweep. The identifier is made per run below —
  // it remembers each album folder's album. The reader is the probe's own
  // (#605): stored details, or a read now — identification never runs
  // ahead of the file reading.
  const music = createMusicIdentifyStore(db);
  const fileDetails = createFileDetailsStore(db);
  const fileReader = createFileReader({ store: fileDetails, access, probe: createProbe() });
  const readMusic = createMusicReader({ fileReader, store: fileDetails });
  const queue = createQueue(connection, LIBRARY_IDENTIFY_QUEUE_NAME);
  const shutdown = new AbortController();
  let retry: NodeJS.Timeout | undefined;
  /** Without a TMDB API key there is nobody to ask about movies and series. */
  const canRefresh: Record<AddedTitlesModule, boolean> = {
    movies: metadataProvider !== null,
    tv: tvMetadataProvider !== null,
    music: true,
  };

  /** A failure is logged, not thrown: the daily refresh fills the details in as well. */
  async function orWarn(task: () => Promise<unknown>): Promise<void> {
    try {
      await task();
    } catch (error) {
      logger.warn(describeJobFailure(undefined, error), 'Metadata refresh did not start');
    }
  }

  const refreshIfDue = (module: AddedTitlesModule) =>
    orWarn(async () => {
      const key = refreshDueKey(module);
      if (!canRefresh[module] || (await redis.exists(key)) === 0) return;
      await onTitlesAdded[module]();
      await redis.del(key);
    });
  const worker = createWorker(
    connection,
    {
      [JOB_NAMES.libraryFileIdentify]: async () => {
        clearTimeout(retry);
        const identifyTv = createTvIdentifier({
          store: tv,
          provider: tvMetadataProvider,
          parseIds: parseSeriesIds,
          readNfo: readSeriesNfo,
        });
        // One identifier per run (#642): the album-folder memory is the
        // run's own, the TV identifier's pattern (#641).
        const identifyMusic = createMusicIdentifier({ store: music });
        const added = new Set<AddedTitlesModule>();
        async function markAdded(module: AddedTitlesModule): Promise<void> {
          if (added.has(module)) return;
          added.add(module);
          await orWarn(() => redis.set(refreshDueKey(module), '1'));
        }
        const { endedReason } = await workGate.run(() => runLibraryIdentify({
          store,
          movieIdentify: async (evidence) => {
            const outcome = await movieIdentify(evidence);
            // Not only for a new movie: a known one may have got its TMDB id just now.
            if (outcome.outcome === 'linked' || outcome.outcome === 'version') {
              await markAdded('movies');
            }
            return outcome;
          },
          tvIdentify: async (file) => {
            const outcome = await identifyTv(file);
            if (outcome.outcome === 'linked' && outcome.created) await markAdded('tv');
            return outcome;
          },
          bookIdentify,
          musicIdentify: async (evidence, options) => {
            const outcome = await identifyMusic(evidence, options);
            if (outcome.outcome === 'linked' && outcome.created) await markAdded('music');
            return outcome;
          },
          promoteVersions: () => promoteSurvivingVersions(movies),
          // Not at the end of the run: reading a large music library takes hours.
          onModuleDone: async (module) => {
            if (module === 'movies' || module === 'music') await refreshIfDue(module);
          },
          readNfo,
          readBook,
          readMusic,
          logger,
          signal: shutdown.signal,
        }));
        // Series wait for a run that finished: the episodes that their details
        // add count as missing until their files are linked.
        if (endedReason === undefined && !shutdown.signal.aborted) await refreshIfDue('tv');
        await onFinished();
        // A rejected key stays rejected until a restart, which starts a run.
        if (endedReason !== undefined && endedReason !== 'unauthorized' && !shutdown.signal.aborted) {
          retry = setTimeout(() => void start(), RETRY_MS);
        }
      },
    },
    // One at a time: identification writes the same rows an import and a
    // person's identify write, and a second run would race them.
    1,
    LIBRARY_IDENTIFY_QUEUE_NAME,
  );
  attachJobFailureLogging(worker, logger);
  // The system stats list this job with those of the shared worker (#514).
  attachJobOutcomeRecording(worker, { redis, logger });

  async function start(): Promise<void> {
    try {
      await queue.add(JOB_NAMES.libraryFileIdentify, {}, {
        // While one runs, further requests become a single run after it: the
        // table knows which files are left (#640).
        deduplication: { id: JOB_NAMES.libraryFileIdentify, keepLastIfActive: true },
        removeOnComplete: true,
        removeOnFail: true,
      });
    } catch (error) {
      logger.warn(describeJobFailure(undefined, error), 'Library identification did not start');
    }
  }

  await queue.upsertJobScheduler(
    JOB_NAMES.libraryFileIdentify,
    { every: INTERVAL_MS },
    {
      name: JOB_NAMES.libraryFileIdentify,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Goes on where the last shutdown cut it off.
  await start();
  return {
    queue,
    start,
    async close() {
      shutdown.abort();
      clearTimeout(retry);
      await worker.close();
      await queue.close();
    },
  };
}