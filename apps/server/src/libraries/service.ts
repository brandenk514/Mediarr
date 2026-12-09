import { JOB_NAMES, type JobName } from '@mediarr/queue';
import type { MediaLibraryDto } from '@mediarr/shared';
import type { MediaServerStore } from '../media-servers/store.js';
import type { LibraryRow, LibraryStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class LibraryServerError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'LibraryServerError';
  }
}

/**
 * BullMQ deduplicates a job whose id is already queued or running, so two
 * triggers for the same target collapse into one job instead of overlapping
 * syncs of the same rows. Completed jobs are removed, freeing the id again.
 */
function syncJobId(target: 'server' | 'library', id: string): string {
  return `module-sync:${target}:${id}`;
}

export interface LibraryServiceDeps {
  libraryStore: LibraryStore;
  mediaServerStore: MediaServerStore;
  /** Enqueues a queue job and returns the (possibly deduplicated) job id. */
  enqueueJob(
    jobName: JobName,
    data: unknown,
    opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
  ): Promise<string>;
}

export interface LibraryService {
  list(): Promise<MediaLibraryDto[]>;
  /** Queues a sync for one library; returns the job that will run it. */
  triggerLibrary(libraryId: string): Promise<string>;
  /** Queues a sync for every library of one media server. */
  triggerServer(serverId: string): Promise<string>;
}

function toDto(row: LibraryRow): MediaLibraryDto {
  return {
    id: row.id,
    mediaServerId: row.mediaServerId,
    externalId: row.externalId,
    contentType: row.contentType,
    moduleId: row.moduleId,
    name: row.name,
    path: row.path,
    syncState: row.syncState,
    lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
    lastError: row.lastError,
    itemCount: row.itemCount,
  };
}

export function createLibraryService(deps: LibraryServiceDeps): LibraryService {
  return {
    async list() {
      const rows = await deps.libraryStore.listLibraries();
      return rows.map(toDto);
    },

    async triggerLibrary(libraryId) {
      const library = await deps.libraryStore.getLibraryById(libraryId);
      if (!library) {
        throw new LibraryServerError(404, 'not_found');
      }
      return deps.enqueueJob(
        JOB_NAMES.moduleSync,
        { libraryId },
        {
          jobId: syncJobId('library', libraryId),
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    },

    async triggerServer(serverId) {
      const server = await deps.mediaServerStore.getById(serverId);
      if (!server) {
        throw new LibraryServerError(404, 'not_found');
      }
      return deps.enqueueJob(
        JOB_NAMES.moduleSync,
        { serverId },
        {
          jobId: syncJobId('server', serverId),
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    },
  };
}