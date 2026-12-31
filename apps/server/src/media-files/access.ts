import { constants } from 'node:fs';
import { access, open, readdir, realpath, stat, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { errnoCode } from '../download-import/fsops.js';
import type { RootFolderStore } from '../root-folders/store.js';
import { storedModifiedAt } from './file-time.js';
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

export interface OpenMediaFile extends MediaFile {
  /** Open for reading; the caller closes it. */
  handle: FileHandle;
  /**
   * Reads from `position` on, in the turn of its root folder, and returns how
   * much it read. For reading more than a little: a disk that stops answering
   * then holds one thread and not one for each reader.
   */
  read(target: Buffer, position: number): Promise<number>;
  /**
   * Closes `handle` in the turn of its root folder, after the reads that are
   * still going on. On a network drive that is offline, closing waits for the
   * drive as well, so many files must not be closed at once. Do not wait for
   * it before answering someone: it can take until the drive is back.
   */
  close(): Promise<void>;
  inode: string;
  device: string;
}

export interface MediaFileAccess {
  /** Takes the stored absolute path; throws MediaFileError when it may not or cannot be opened. */
  resolve(storedPath: string): Promise<MediaFile>;
  /**
   * The same, and opens the file. For a program that gets the open file instead
   * of a path (issue #605): it then needs no access to any other file.
   */
  open(storedPath: string): Promise<OpenMediaFile>;
  /** The names of all files in the folder of this one, itself included. */
  filesBeside(storedPath: string): Promise<string[]>;
  /** The names of all files in this folder, which may be the root folder itself. */
  filesIn(storedFolder: string): Promise<string[]>;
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

/** The names of what is directly in a folder that withPath checked, without its folders. */
async function fileNames(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }); // eslint-disable-line security/detect-non-literal-fs-filename -- see above
  return entries.filter((entry) => !entry.isDirectory()).map(({ name }) => name);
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
  /** Runs `task` on the checked path, in the turn of its root folder. */
  async function withPath<T>(
    storedPath: string,
    kind: 'file' | 'folder',
    task: (file: MediaFile, folder: string) => Promise<T>,
  ): Promise<T> {
    const folder = (await rootFolderStore.list()).find(
      ({ path }) => isInside(path, storedPath) || (kind === 'folder' && path === storedPath),
    );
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
        if (!isInside(realFolder, path) && (kind === 'file' || path !== realFolder)) {
          throw new MediaFileError('file_outside_root_folder');
        }
        const stats = await stat(path, { bigint: true }); // eslint-disable-line security/detect-non-literal-fs-filename -- checked above
        if (kind === 'file' ? !stats.isFile() : !stats.isDirectory()) {
          throw new MediaFileError('not_a_file');
        }
        await access(path, constants.R_OK);
        return await task(
          {
            path,
            rootFolderId: folder.id,
            size: Number(stats.size),
            modifiedAt: storedModifiedAt(stats),
          },
          folder.path,
        );
      });
    } catch (error) {
      throw toMediaFileError(error);
    }
  }

  const withFile = <T>(
    storedPath: string,
    task: (file: MediaFile, folder: string) => Promise<T>,
  ) => withPath(storedPath, 'file', task);

  return {
    resolve: (storedPath) => withFile(storedPath, async (file) => file),

    filesBeside: (storedPath) =>
      // Where the library has it: a file behind a symlink has other neighbours.
      withFile(storedPath, () => fileNames(dirname(storedPath))),

    filesIn: (storedFolder) => withPath(storedFolder, 'folder', ({ path }) => fileNames(path)),

    async open(storedPath) {
      let abandoned = false;
      try {
        return await withFile(storedPath, async (file, folder) => {
          // O_NOFOLLOW and O_NONBLOCK: the file may have been swapped for a
          // symlink or a pipe since it was checked.
          const handle = await open( // eslint-disable-line security/detect-non-literal-fs-filename -- the path checked by withFile
            file.path,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          );
          try {
            const stats = await handle.stat({ bigint: true });
            if (!stats.isFile()) throw new MediaFileError('not_a_file');
            // The gate gave up on this call, so nobody else can close it.
            if (abandoned) throw new MediaFileError('folder_unresponsive');
            return {
              ...file,
              handle,
              async read(target, position) {
                try {
                  return await gate.run(
                    folder,
                    async () => (await handle.read(target, 0, target.length, position)).bytesRead,
                  );
                } catch (error) {
                  throw toMediaFileError(error);
                }
              },
              close: () => gate.run(folder, () => handle.close(), { mustRun: true }),
              size: Number(stats.size),
              modifiedAt: storedModifiedAt(stats),
              inode: String(stats.ino),
              device: String(stats.dev),
            };
          } catch (error) {
            await handle.close();
            throw error;
          }
        });
      } catch (error) {
        abandoned = true;
        throw error;
      }
    },
  };
}
