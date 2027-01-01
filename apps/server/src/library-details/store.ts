import { and, asc, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  LIBRARY_FILE_READ_ERROR,
  type LibraryFileReadError,
  type LibraryFileReason,
  type RootFolderModule,
} from '@mediarr/shared';
import type { FileDetails } from './details.js';
import { READER_VERSION, type ProbeResult } from './ffprobe.js';

const { libraryFiles, libraryFileDetails, rootFolders } = schema;

/** The modules whose files hold video or sound. */
const MODULES: RootFolderModule[] = ['tv', 'movies', 'music'];

/**
 * What a disk or a busy server can cause as well as the file: worth
 * another try. The store retries them after TRY_AGAIN_AFTER_MS, and the
 * music reader (#642) holds a file whose read answered with one of them
 * instead of identifying it by its path — a read that may pass later must
 * not be settled by the path now (#687 review's rule).
 */
export const MAY_PASS: LibraryFileReadError[] = [
  'no_permission',
  'read_failed',
  'timed_out',
  'reader_failed',
];
const TRY_AGAIN_AFTER_MS = 24 * 60 * 60 * 1000;

const NOT_UTF8: LibraryFileReason = 'name_not_utf8';

/** Which version of a file something is about. */
export interface FileFacts {
  size: number;
  modifiedAt: Date;
  inode: string;
  device: string;
}

export interface FileToRead extends FileFacts {
  id: string;
  rootPath: string;
  /** Relative to the root folder. */
  path: string;
}

export interface FileDetailsStore {
  /** The root folders whose files are read. */
  folders(): Promise<Array<{ id: string; path: string }>>;
  /**
   * The files of a root folder that were never read, that changed since, or that
   * are worth another try; by path, from the one after `after` on.
   */
  unread(query: {
    rootFolderId: string;
    after: string | null;
    limit: number;
    now: Date;
  }): Promise<FileToRead[]>;
  /** One file, with what is stored about the version the last scan saw. */
  file(id: string): Promise<{ file: FileToRead; stored: ProbeResult | null } | null>;
  /** Does nothing when the file's row is gone by now. */
  save(id: string, facts: FileFacts, result: ProbeResult, readAt: Date): Promise<void>;
}

export const FILE_COLUMNS = {
  id: libraryFiles.id,
  rootPath: rootFolders.path,
  path: libraryFiles.path,
  size: libraryFiles.size,
  modifiedAt: libraryFiles.modifiedAt,
  inode: libraryFiles.inode,
  device: libraryFiles.device,
};

/**
 * No details, or those of another version of the file, or by an older reader.
 * Size and date tell versions apart, as for the scanner. The inode does not:
 * some network and FUSE mounts give a file a new one again and again, and the
 * whole library would be read each time.
 */
const OUTDATED = or(
  isNull(libraryFileDetails.fileId),
  lt(libraryFileDetails.readerVersion, READER_VERSION),
  ne(libraryFileDetails.size, libraryFiles.size),
  ne(libraryFileDetails.modifiedAt, libraryFiles.modifiedAt),
);

function toResult(row: typeof libraryFileDetails.$inferSelect): ProbeResult {
  if (row.error !== null) return { error: LIBRARY_FILE_READ_ERROR.parse(row.error) };
  return {
    // Only `save` writes these columns, and an older shape has an older version.
    details: {
      container: row.container,
      durationMs: row.durationMs,
      bitRate: row.bitRate,
      video: row.video,
      audio: row.audio,
      subtitles: row.subtitles,
      tags: row.tags,
      chapters: row.chapters,
      overdriveMarkers: row.overdriveMarkers,
    } as FileDetails,
  };
}

/** Drizzle wraps the driver's error. */
function isMissingReference(error: unknown): boolean {
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  return (cause as { code?: unknown } | null)?.code === '23503';
}

export function createFileDetailsStore(db: MediarrDb): FileDetailsStore {
  return {
    async folders() {
      return db
        .select({ id: rootFolders.id, path: rootFolders.path })
        .from(rootFolders)
        .where(inArray(rootFolders.moduleId, MODULES))
        .orderBy(asc(rootFolders.path));
    },

    async unread({ rootFolderId, after, limit, now }) {
      return db
        .select(FILE_COLUMNS)
        .from(libraryFiles)
        .innerJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
        .leftJoin(libraryFileDetails, eq(libraryFileDetails.fileId, libraryFiles.id))
        .where(
          and(
            eq(libraryFiles.rootFolderId, rootFolderId),
            after === null ? undefined : gt(libraryFiles.path, after),
            isNull(libraryFiles.missingSince),
            ne(libraryFiles.state, 'ignored'),
            sql`${libraryFiles.reason} is distinct from ${NOT_UTF8}`,
            or(
              OUTDATED,
              and(
                inArray(libraryFileDetails.error, MAY_PASS),
                lt(libraryFileDetails.readAt, new Date(now.getTime() - TRY_AGAIN_AFTER_MS)),
              ),
            ),
          ),
        )
        .orderBy(asc(libraryFiles.path))
        .limit(limit);
    },

    async file(id) {
      const [row] = await db
        .select({ file: FILE_COLUMNS, details: libraryFileDetails, outdated: sql<boolean>`${OUTDATED}` })
        .from(libraryFiles)
        .innerJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
        .leftJoin(libraryFileDetails, eq(libraryFileDetails.fileId, libraryFiles.id))
        .where(eq(libraryFiles.id, id));
      if (row === undefined) return null;
      const { file, details, outdated } = row;
      return { file, stored: details === null || outdated ? null : toResult(details) };
    },

    async save(id, { size, modifiedAt, inode, device }, result, readAt) {
      const details = 'details' in result ? result.details : null;
      const values = {
        size,
        modifiedAt,
        inode,
        device,
        readAt,
        readerVersion: READER_VERSION,
        error: 'error' in result ? result.error : null,
        container: details?.container ?? null,
        durationMs: details?.durationMs ?? null,
        bitRate: details?.bitRate ?? null,
        video: details?.video ?? null,
        audio: details?.audio ?? [],
        subtitles: details?.subtitles ?? [],
        tags: details?.tags ?? null,
        chapters: details?.chapters ?? null,
        overdriveMarkers: details?.overdriveMarkers ?? null,
      };
      try {
        await db
          .insert(libraryFileDetails)
          .values({ fileId: id, ...values })
          .onConflictDoUpdate({ target: libraryFileDetails.fileId, set: values });
      } catch (error) {
        if (!isMissingReference(error)) throw error;
      }
    },
  };
}
