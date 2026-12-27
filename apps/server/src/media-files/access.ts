import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { errnoCode } from '../download-import/fsops.js';
import type { RootFolderStore } from '../root-folders/store.js';
import { FsGateError, type FsGate } from './fs-gate.js';

/**
 * The one way from a stored file to a path that may be opened (issue #604).
 * Whatever reads a media file, itself or through a program such as ffmpeg,
 * opens the path returned here and never the stored one: a row can be edited,
 * and a symlink in a media folder can point anywhere on the server.
 */

export type MediaFileErrorCode =
  | 'file_outside_root_folder'
  | 'file_not_found'
  | 'not_a_file'
  | 'file_not_readable'
  | 'folder_unresponsive'
  | 'folder_busy'
  | 'file_io_error';

/** Carries a static code only, never a path. */
export class MediaFileError extends Error {
  constructor(readonly code: MediaFileErrorCode) {
    super(code);
    this.name = 'MediaFileError';
  }
}

export interface MediaFile {
  /** The real path, without symlinks: the one to open. */
  path: string;
  rootFolderId: string;
  size: number;
  modifiedAt: Date;
}

export interface MediaFileAccess {
  /** Takes the stored absolute path; throws MediaFileError when it may not or cannot be opened. */
  resolve(storedPath: string): Promise<MediaFile>;
}

export interface MediaFileAccessDeps {
  rootFolderStore: Pick<RootFolderStore, 'list'>;
  /** The process's gate: see fs-gate.ts. */
  gate: FsGate;
}

/** What the API answers: only admins learn what is wrong with the file. */
export function mediaFileErrorBody(
  error: MediaFileError,
  role: 'admin' | 'user',
): { error: string } {
  return { error: role === 'admin' ? error.code : 'file_unreachable' };
}

function isInside(folder: string, path: string): boolean {
  return path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);
}

function toMediaFileError(error: unknown): MediaFileError {
  if (error instanceof MediaFileError) return error;
  if (error instanceof FsGateError) {
    return new MediaFileError(error.code === 'busy' ? 'folder_busy' : 'folder_unresponsive');
  }
  switch (errnoCode(error)) {
    case 'ENOENT':
    case 'ENOTDIR':
    case 'ELOOP':
    case 'ENAMETOOLONG':
      return new MediaFileError('file_not_found');
    case 'EACCES':
    case 'EPERM':
      return new MediaFileError('file_not_readable');
    default:
      return new MediaFileError('file_io_error');
  }
}

export function createMediaFileAccess({
  rootFolderStore,
  gate,
}: MediaFileAccessDeps): MediaFileAccess {
  return {
    async resolve(storedPath) {
      const folder = (await rootFolderStore.list()).find(({ path }) => isInside(path, storedPath));
      if (
        folder === undefined ||
        storedPath.includes('\0') ||
        storedPath.split('/').includes('..')
      ) {
        throw new MediaFileError('file_outside_root_folder');
      }
      try {
        return await gate.run(folder.path, async () => {
          // The root folder may be a symlink itself; what counts is where
          // both really are.
          const realFolder = await realpath(folder.path); // eslint-disable-line security/detect-non-literal-fs-filename -- a configured root folder
          const path = await realpath(storedPath); // eslint-disable-line security/detect-non-literal-fs-filename -- checked against the root folder below
          if (!isInside(realFolder, path)) {
            throw new MediaFileError('file_outside_root_folder');
          }
          const stats = await stat(path); // eslint-disable-line security/detect-non-literal-fs-filename -- checked above
          if (!stats.isFile()) {
            throw new MediaFileError('not_a_file');
          }
          await access(path, constants.R_OK);
          return {
            path,
            rootFolderId: folder.id,
            size: stats.size,
            // Cut to milliseconds as the scanner does (#637), so the two compare
            // equal; stats.mtime is rounded.
            modifiedAt: new Date(Math.trunc(stats.mtimeMs)),
          };
        });
      } catch (error) {
        throw toMediaFileError(error);
      }
    },
  };
}
