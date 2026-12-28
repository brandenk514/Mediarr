import { constants } from 'node:fs';
import { chmod, copyFile, link, mkdir, rename, rm, stat } from 'node:fs/promises';
import { storedModifiedAt } from '../media-files/file-time.js';

/**
 * The filesystem boundary of the download import pipeline (#32). Tests run
 * the whole pipeline against an in-memory fake; production wraps
 * node:fs/promises. stat returns null for a missing path (ENOENT) — every
 * other error propagates and the pipeline records it as io_error.
 */
export interface FsStat {
  size: number;
  isDirectory: boolean;
}

/**
 * The identity facts of a file as the library scanner records them (#639).
 * They are built exactly like the scanner's walk does — storedModifiedAt
 * from a bigint stat, the inode and device as their strings — so a placed
 * file is recognized by the next scan and not added a second time.
 */
export interface FsFileFacts {
  size: number;
  modifiedAt: Date;
  inode: string;
  device: string;
}

export interface FsOps {
  /** Creates the directory and any missing parents. */
  mkdir(path: string): Promise<void>;
  stat(path: string): Promise<FsStat | null>;
  /** The scanner's facts of one file (#639); null for a missing path. */
  facts(path: string): Promise<FsFileFacts | null>;
  link(from: string, to: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Copies one file, overwriting `to`; works across filesystems. */
  copy(from: string, to: string): Promise<void>;
  /** Deletes one file; a missing path is not an error. */
  remove(path: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
}

/** The errno code of a node error, for EXDEV-style branching; null when absent. */
export function errnoCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

export function createFsOps(): FsOps {
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true }); // eslint-disable-line security/detect-non-literal-fs-filename -- the pipeline computes every path; dynamic by design
    },
    async stat(path) {
      try {
        const stats = await stat(path); // eslint-disable-line security/detect-non-literal-fs-filename -- the pipeline computes every path; dynamic by design
        return { size: stats.size, isDirectory: stats.isDirectory() };
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') {
          return null;
        }
        throw error;
      }
    },
    async facts(path) {
      try {
        // bigint, like the scanner's walk (#639): the values must be the
        // ones the scan would produce for the same file, or it records a
        // change that never happened. A placed file is never a symlink, so
        // stat reads what the walk's lstat-and-follow would.
        const stats = await stat(path, {
          bigint: true,
        }); // eslint-disable-line security/detect-non-literal-fs-filename -- the pipeline computes every path; dynamic by design
        return {
          size: Number(stats.size),
          modifiedAt: storedModifiedAt(stats),
          inode: String(stats.ino),
          device: String(stats.dev),
        };
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') {
          return null;
        }
        throw error;
      }
    },
    async link(from, to) {
      await link(from, to); // eslint-disable-line security/detect-non-literal-fs-filename -- the pipeline computes every path; dynamic by design
    },
    async rename(from, to) {
      await rename(from, to); // eslint-disable-line security/detect-non-literal-fs-filename -- the pipeline computes every path; dynamic by design
    },
    async copy(from, to) {
      // FICLONE: a copy-on-write clone where the filesystem offers one, a
      // plain copy everywhere else.
      await copyFile(from, to, constants.COPYFILE_FICLONE);
    },
    async remove(path) {
      await rm(path, { force: true });
    },
    async chmod(path, mode) {
      await chmod(path, mode); // eslint-disable-line security/detect-non-literal-fs-filename -- the pipeline computes every path; dynamic by design
    },
  };
}