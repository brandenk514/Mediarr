import type { Express, RequestHandler } from 'express';
import { API_PREFIX, type BackupSchedule, type LibraryScanSettings } from '@mediarr/shared';
import type { createQueue, JobName } from '@mediarr/queue';
import type { ModuleContext } from '@mediarr/module-api';
import type { AudiobookMetadataProvider } from '@mediarr/module-audiobooks';
import type { BooksCatalog } from '@mediarr/module-books';
import type { MusicCatalog } from '@mediarr/module-music';
import type { TvIdentifyProvider } from '@mediarr/module-tv';
import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import type { ApiTrafficMetrics } from '../lib/api-traffic.js';
import type { Logger } from '../lib/logger.js';
import { requireAdmin } from '../auth/middleware.js';
import type { ImportLock } from '../download-import/lock.js';
import type { LibraryMatchService } from '../library-match/service.js';
import type { LibraryScanControl, LibraryScanTrigger } from '../library-scan/jobs.js';
import type { LibraryFolderWatcher } from '../library-scan/watcher.js';
import type { MetadataRefreshEnqueue } from '../metadata-refresh/worker.js';
import type { McpToolDeps } from '../mcp/tools.js';
import type { ModuleRegistry } from '../modules/registry.js';
import type { ServerConfig } from '../config.js';
import type { FsGate } from '../media-files/fs-gate.js';
import type { Conversions } from '../playback/conversions.js';
import type { WantedGets } from '../wanted-search/get.js';
import type { RootFolderMonitor } from '../root-folders/monitor.js';
import type { SessionStore } from '../auth/sessions.js';
import type { BackupScheduleStore } from '../backups/settings.js';
import type { BackupService } from '../backups/service.js';
import type { BackupStatusStore } from '../backups/status.js';

export interface AppDeps {
  db: MediarrDb;
  redis: Redis;
  store: SessionStore;
  config: ServerConfig;
  logger: Logger;
  registry: ModuleRegistry;
  moduleCtx: ModuleContext;
  /**
   * The metadata clients the MCP tools search with. Each client throttles
   * and caches per instance, so these must be the process's existing
   * instances — a second one would double the request rate the anonymous
   * providers allow.
   */
  metadataProviders: Pick<
    McpToolDeps,
    | 'tvMetadataProvider'
    | 'movieMetadataProvider'
    | 'musicMetadataProvider'
    | 'booksMetadataProvider'
  > & {
    // The same two clients also find what the library does not have (#616).
    musicMetadataProvider: MusicCatalog;
    booksMetadataProvider: BooksCatalog;
    // Finds a series by its IMDb id as well (#645).
    tvMetadataProvider: TvIdentifyProvider | null;
  };
  /**
   * The process's one Audnexus client (#410): the metadata routes (#407),
   * the cover routes and the artwork worker all ask through it, so its
   * throttle and cache stay the process's — a second one would double the
   * request rate the anonymous service allows.
   */
  audiobooksMetadataProvider: AudiobookMetadataProvider;
  startedAt: number;
  /** Every BullMQ queue of the process (#266): the system stats read the job counts from them. */
  queues: ReadonlyArray<ReturnType<typeof createQueue>>;
  /**
   * The in-process API traffic aggregates (#266): the middleware counts
   * every request beside the access log, the system stats read them. One
   * instance per process — a second would split the aggregates.
   */
  apiTraffic: ApiTrafficMetrics;
  /** The worker's import lock: the manual retry (#281) must not overlap the sweep. */
  importLock: ImportLock;
  /** What the server can do with each root folder (#604); the worker keeps it current. */
  rootFolderMonitor: RootFolderMonitor;
  /** Starts scans of root folders (#637), on their own queue. */
  libraryScanTrigger: LibraryScanTrigger;
  /** The progress of the scans, and stopping them (#645). */
  libraryScanControl: LibraryScanControl;
  /** Matches an older library to the media folders (#648). */
  libraryMatch: LibraryMatchService;
  /** Looks at the files that have no title yet (#640), after a person changed some of them (#645). */
  startLibraryIdentify(): Promise<void>;
  /** Looks for covers that are missing (#644). */
  startArtwork(): Promise<void>;
  /** Watches the media folders for changes and re-scans the folder that
   * changed (#647); the root-folder service and the settings routes drive it. */
  libraryWatcher: LibraryFolderWatcher;
  /** Re-applies the scheduled-scan scheduler and the folder watcher from the
   * settings (#647): the settings row is the source of truth, as with the
   * backup schedule (#570). */
  syncLibraryScanSettings(settings: LibraryScanSettings): Promise<void>;
  /**
   * The process's shared filesystem gate (#604): the root-folder monitor
   * and the storage collector (#513) check through the same instance, so a
   * dead network drive cannot use up the threads the rest of the server
   * needs. One gate per process — a second would hand out the same threads
   * again.
   */
  fsGate: FsGate;
  /** Converts videos for browsers that cannot play them (#609). */
  conversions: Pick<Conversions, 'start' | 'hardwareStatus' | 'testHardware'>;
  /** Get, Upgrade and Get all (#595); shares its lock and state with the sweeps. */
  wantedGets: WantedGets;
  /** The jobs that send books to e-readers (#442), by the id of the send. */
  bookSending: {
    enqueue(sendId: string): Promise<void>;
    isQueued(sendId: string): Promise<boolean>;
  };
  /** The backup engine (#568): routes list/download/delete; the worker creates. */
  backupService: BackupService;
  /** The stored outcome of the last backup attempt (#568): /status returns it. */
  backupStatus: BackupStatusStore;
  /** The backup schedule settings and the last scheduled run marker (#570). */
  backupSchedule: BackupScheduleStore;
  /** Re-applies the BullMQ job scheduler from the settings (#570): the
   * settings row is the source of truth, Redis holds only the scheduler. */
  syncBackupSchedule(schedule: BackupSchedule): Promise<void>;
  /**
   * Enqueues a background job and returns the (possibly deduplicated) job
   * id. Distinct from moduleCtx.enqueueJob because some triggers pass BullMQ
   * opts (dedupe ids, removal policies) that the module contract lacks.
   */
  enqueueJob(
    jobName: JobName,
    data: unknown,
    opts?: {
      jobId?: string;
      deduplication?: { id: string; keepLastIfActive?: boolean };
      removeOnComplete?: boolean;
      removeOnFail?: boolean;
    },
  ): Promise<string>;
  /**
   * Enqueues a music/books metadata refresh on the dedicated queue (#596
   * review) and returns the job id. The manual triggers ride the dedicated
   * worker, not the shared one — a manual sweep is as long as the scheduled
   * one, and the shared worker exists for the jobs that must not wait.
   */
  enqueueMetadataRefreshJob: MetadataRefreshEnqueue;
}

/**
 * Mounts under the API prefix, by who may call them. Everything but health
 * and the sign-in routes goes through one of these.
 */
export interface Routes {
  /** Any signed-in user, by cookie or bearer token. */
  signedIn(path: string, ...handlers: RequestHandler[]): void;
  /** One GET route for any signed-in user; unlike a mount, it covers no subpaths. */
  signedInGet(path: string, handler: RequestHandler): void;
  /** Admins only: configuration, and everything that changes the library. */
  admin(path: string, ...handlers: RequestHandler[]): void;
}

export function createRoutes(app: Express, requireSession: RequestHandler): Routes {
  return {
    signedIn: (path, ...handlers) =>
      void app.use(`${API_PREFIX}${path}`, requireSession, ...handlers),
    signedInGet: (path, handler) =>
      void app.get(`${API_PREFIX}${path}`, requireSession, handler),
    admin: (path, ...handlers) =>
      void app.use(`${API_PREFIX}${path}`, requireSession, requireAdmin, ...handlers),
  };
}
