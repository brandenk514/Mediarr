import type { BigIntStats } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import type { LibraryScanReason, RootFolderModule } from '@mediarr/shared';
import { errnoCode } from '../download-import/fsops.js';
import { FsGateError, type FsGate } from '../media-files/fs-gate.js';
import { isLibraryFile } from '../media-files/media-types.js';
import { storedName } from './file-name.js';
import {
  IGNORE_FILE,
  isExtra,
  isHidden,
  isSkippedFile,
  isSkippedFolder,
  MAX_EMPTY_IGNORE_BYTES,
  UNFINISHED_MARKER,
} from './skip-rules.js';

/**
 * Lists the media files of a root folder (issue #637), in the byte order of
 * their paths: the order `library_files.path` sorts in, so that the scanner
 * compares the two side by side. In memory are only the entries of the folders
 * it is in at that moment.
 *
 * Nothing is opened, so no file and no time changes. Paths are bytes until
 * they are stored, because a name need not be valid UTF-8.
 */

/** Ends a scan; what is known about the files stays as it is. */
export class ScanStopped extends Error {
  constructor(readonly code: LibraryScanReason) {
    super(code);
    this.name = 'ScanStopped';
  }
}

/** The server is shutting down. The scan starts again with the next start. */
export class ScanAborted extends Error {
  constructor() {
    super('scan_aborted');
    this.name = 'ScanAborted';
  }
}

export interface FoundFile {
  /** Relative to the root folder. */
  path: string;
  /** False when the path had to be escaped, so the file cannot be opened by it. */
  validName: boolean;
  size: number;
  modifiedAt: Date;
  inode: string;
  device: string;
  /** Whether a symlink is on the way to it, or it is one. */
  viaLink: boolean;
}

export interface WalkDeps {
  gate: FsGate;
  /** Why the root folder cannot be scanned, or null when it can. */
  checkRoot(): Promise<LibraryScanReason | null>;
}

export interface WalkRequest {
  root: string;
  moduleId: RootFolderModule;
  /** Only what is in this folder, relative to the root; empty for all of it. */
  folder: string;
  signal: AbortSignal;
}

export interface Walk {
  files(): AsyncGenerator<FoundFile>;
  /** Paths that could not be read: what is stored below them says nothing about the disk. */
  readonly unreadable: ReadonlySet<string>;
  /** Files whose path is too long to be stored. */
  readonly tooLong: number;
  /** Whether the root folder holds anything that is not hidden or a system folder. */
  readonly rootHasEntries: boolean;
  /** Throws ScanStopped unless the root folder is still there, and the same one. */
  verifyRoot(): Promise<void>;
}

/** How long a scan holds the folder's thread before others, such as a player, get a turn. */
const TURN_MS = 200;

/** Postgres cannot index more than about 2700 bytes. */
const MAX_PATH_BYTES = 2000;

const SLASH = Buffer.from('/');

/** Outside the years 1 to 9999, Postgres does not take the dates JavaScript writes. */
const MIN_TIME = Date.parse('0001-01-01T00:00:00Z');
const MAX_TIME = Date.parse('9999-12-31T00:00:00Z');

function modifiedAt(stats: BigIntStats): Date {
  const time = Number(stats.mtimeMs);
  return new Date(time >= MIN_TIME && time <= MAX_TIME ? time : 0);
}

function identity(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}`;
}

function isInside(folder: Buffer, path: Buffer): boolean {
  const prefix = folder.at(-1) === SLASH[0] ? folder : Buffer.concat([folder, SLASH]);
  return path.length > prefix.length && path.subarray(0, prefix.length).equals(prefix);
}

interface Entry {
  name: Buffer;
  text: string;
  valid: boolean;
  stats: BigIntStats;
  isFolder: boolean;
  viaLink: boolean;
  sortKey: Buffer;
}

interface Folder {
  /** Where it is on the disk. */
  location: Buffer;
  /** Its stored path; empty for the root folder. */
  path: string;
  validName: boolean;
  depth: number;
  /** The folders on the way to this one, by device and inode. */
  parents: readonly string[];
  /** Whether a symlink is on the way. */
  viaLink: boolean;
  /** What is left of the requested folder below this one. */
  within: readonly string[];
}

export function createWalk({ gate, checkRoot }: WalkDeps, request: WalkRequest): Walk {
  const { root, moduleId, signal } = request;
  const unreadable = new Set<string>();
  let tooLong = 0;
  let rootHasEntries = false;
  let rootIdentity: string | null = null;

  /** Runs filesystem calls on the root folder's thread; they must follow one another. */
  async function turn<T>(task: () => Promise<T>): Promise<T> {
    if (signal.aborted) throw new ScanAborted();
    try {
      return await gate.run(root, task);
    } catch (error) {
      if (error instanceof FsGateError) {
        throw new ScanStopped(
          error.code === 'busy' ? 'folder_not_checked' : 'folder_unresponsive',
        );
      }
      throw error;
    }
  }

  async function verifyRoot(): Promise<void> {
    if (signal.aborted) throw new ScanAborted();
    const reason = await checkRoot();
    if (reason !== null) throw new ScanStopped(reason);
    let found: string;
    try {
      found = await turn(async () => identity(await stat(root, { bigint: true }))); // eslint-disable-line security/detect-non-literal-fs-filename -- a configured root folder
    } catch (error) {
      if (error instanceof ScanStopped || error instanceof ScanAborted) throw error;
      throw new ScanStopped('folder_changed');
    }
    // An unmounted disk leaves an empty folder behind, which is another one.
    if (rootIdentity !== null && rootIdentity !== found) throw new ScanStopped('folder_changed');
    rootIdentity = found;
  }

  /**
   * A folder or file that cannot be read is left out, but a whole disk that
   * cannot be read ends the scan.
   */
  async function handleError(path: string, error: unknown): Promise<void> {
    if (error instanceof ScanStopped || error instanceof ScanAborted) throw error;
    const code = errnoCode(error);
    if (code === null) throw error;
    await verifyRoot();
    if (code !== 'ENOENT' && code !== 'ENOTDIR') unreadable.add(path);
  }

  /** Where a symlink leads, or null when a scan does not follow it. */
  async function followLink(
    location: Buffer,
    realRoot: Buffer,
    folder: Folder,
  ): Promise<BigIntStats | null> {
    try {
      const target = await realpath(location, { encoding: 'buffer' }); // eslint-disable-line security/detect-non-literal-fs-filename -- checked against the root folder below
      if (!isInside(realRoot, target)) return null;
      const stats = await stat(location, { bigint: true }); // eslint-disable-line security/detect-non-literal-fs-filename -- checked above
      // One link on the way is enough: links to folders that hold links could
      // multiply without end.
      const repeats = folder.viaLink || folder.parents.includes(identity(stats));
      return stats.isDirectory() && repeats ? null : stats;
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return null;
      throw error;
    }
  }

  /** Null when the folder is gone, cannot be read, or asks to be ignored. */
  async function readEntries(folder: Folder, realRoot: Buffer): Promise<Entry[] | null> {
    let names: Buffer[];
    try {
      names = await turn(() => readdir(folder.location, { encoding: 'buffer' })); // eslint-disable-line security/detect-non-literal-fs-filename -- below a configured root folder
    } catch (error) {
      await handleError(folder.path, error);
      return null;
    }
    if (names.some((name) => name.toString('latin1') === IGNORE_FILE)) {
      const ignoreFile = Buffer.concat([folder.location, SLASH, Buffer.from(IGNORE_FILE)]);
      try {
        const { size } = await turn(() => stat(ignoreFile, { bigint: true })); // eslint-disable-line security/detect-non-literal-fs-filename -- below a configured root folder; only its size is read
        if (size <= MAX_EMPTY_IGNORE_BYTES) return null;
      } catch (error) {
        // It is not known whether the folder counts, so its rows stay as they are.
        await handleError(folder.path, error);
        if (unreadable.has(folder.path)) return null;
      }
    }

    const unfinished = new Set(
      names
        .map((name) => name.toString('latin1'))
        .filter((name) => name.endsWith(UNFINISHED_MARKER))
        .map((name) => name.slice(0, -UNFINISHED_MARKER.length)),
    );
    const visible = names
      .filter((name) => !unfinished.has(name.toString('latin1')))
      .map((name) => ({ name, ...storedName(name) }))
      .filter(({ text }) => !isHidden(text));
    if (folder.depth === 0) {
      rootHasEntries = visible.some(({ text }) => !isSkippedFolder(moduleId, text, 0));
    }
    const wanted =
      folder.within.length === 0 ? visible : visible.filter(({ text }) => text === folder.within.at(0));

    const entries: Entry[] = [];
    let next = 0;
    while (next < wanted.length) {
      const failed: Array<{ path: string; error: unknown }> = [];
      await turn(async () => {
        const end = performance.now() + TURN_MS;
        while (next < wanted.length && performance.now() < end) {
          const { name, text, valid } = wanted.at(next)!;
          next += 1;
          const location = Buffer.concat([folder.location, SLASH, name]);
          try {
            let stats: BigIntStats | null = await lstat(location, { bigint: true }); // eslint-disable-line security/detect-non-literal-fs-filename -- below a configured root folder
            const isLink = stats.isSymbolicLink();
            if (isLink) stats = await followLink(location, realRoot, folder);
            if (stats === null) continue;
            const isFolder = stats.isDirectory();
            const skipped = isFolder
              ? isSkippedFolder(moduleId, text, folder.depth)
              : folder.within.length > 0 ||
                !stats.isFile() ||
                !isLibraryFile(moduleId, text) ||
                isSkippedFile(moduleId, text, Number(stats.size));
            if (skipped) continue;
            entries.push({
              name,
              text,
              valid,
              stats,
              isFolder,
              viaLink: folder.viaLink || isLink,
              // What follows a folder's name in a path is a slash.
              sortKey: Buffer.from(isFolder ? `${text}/` : text),
            });
          } catch (error) {
            failed.push({ path: folder.path === '' ? text : `${folder.path}/${text}`, error });
          }
        }
      });
      for (const { path, error } of failed) await handleError(path, error);
    }
    const files = entries.filter(({ isFolder }) => !isFolder).map(({ text }) => text);
    return entries
      .filter(({ text, isFolder }) => isFolder || !isExtra(moduleId, text, folder.depth, files))
      .sort((a, b) => Buffer.compare(a.sortKey, b.sortKey));
  }

  async function* walkFolder(folder: Folder, realRoot: Buffer): AsyncGenerator<FoundFile> {
    const entries = await readEntries(folder, realRoot);
    if (entries === null) return;
    for (const entry of entries) {
      const path = folder.path === '' ? entry.text : `${folder.path}/${entry.text}`;
      const validName = folder.validName && entry.valid;
      if (entry.isFolder) {
        yield* walkFolder(
          {
            location: Buffer.concat([folder.location, SLASH, entry.name]),
            path,
            validName,
            depth: folder.depth + 1,
            parents: [...folder.parents, identity(entry.stats)],
            viaLink: entry.viaLink,
            within: folder.within.slice(1),
          },
          realRoot,
        );
      } else if (Buffer.byteLength(path) > MAX_PATH_BYTES) {
        tooLong += 1;
      } else {
        yield {
          path,
          validName,
          size: Number(entry.stats.size),
          modifiedAt: modifiedAt(entry.stats),
          inode: String(entry.stats.ino),
          device: String(entry.stats.dev),
          viaLink: entry.viaLink,
        };
      }
    }
  }

  return {
    unreadable,
    get tooLong() {
      return tooLong;
    },
    get rootHasEntries() {
      return rootHasEntries;
    },
    verifyRoot,
    async *files() {
      await verifyRoot();
      let realRoot: Buffer;
      try {
        realRoot = await turn(() => realpath(root, { encoding: 'buffer' })); // eslint-disable-line security/detect-non-literal-fs-filename -- a configured root folder
      } catch (error) {
        if (error instanceof ScanStopped || error instanceof ScanAborted) throw error;
        throw new ScanStopped('folder_changed');
      }
      yield* walkFolder(
        {
          location: Buffer.from(root),
          path: '',
          validName: true,
          depth: 0,
          parents: [rootIdentity!],
          viaLink: false,
          within: request.folder === '' ? [] : request.folder.split('/'),
        },
        realRoot,
      );
    },
  };
}
