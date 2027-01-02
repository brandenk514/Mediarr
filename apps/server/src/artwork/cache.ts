import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ARTWORK_WIDTHS, type ArtworkKind, type ArtworkType } from '@mediarr/shared';
import { errnoCode } from '../download-import/fsops.js';
import type { OpenPicture, Pictures } from './pictures.js';

/* eslint-disable security/detect-non-literal-fs-filename -- the configured folder, and names made of checked kinds, ids and versions */

/**
 * The one folder for the pictures of all modules (issue #644), with a folder
 * for each. It may be emptied at any time: the job fills it again.
 */

/** Whose folder a picture is in; also the module to check for who may see it (#558). */
export const ARTWORK_MODULE = {
  movie: 'movies',
  series: 'tv',
  artist: 'music',
  album: 'music',
  book: 'books',
  // A book's cover and an author's image share the module's folder (#410).
  audiobook: 'audiobooks',
  audiobookAuthor: 'audiobooks',
} as const satisfies Record<ArtworkKind, string>;

const MODULE_FOLDERS = [...new Set(Object.values(ARTWORK_MODULE))];
/** Only files with such a name are Mediarr's to delete. The kind is letters
 * only, camel case included (#410's `audiobookAuthor`). */
const NAME = /^[a-zA-Z]+-[0-9a-f-]{36}-[a-z]+-[0-9a-f]{16}-\d+\.jpg$/;

export interface PictureRef {
  kind: ArtworkKind;
  titleId: string;
  type: ArtworkType;
  version: string;
}

export interface ArtworkCache {
  /** Throws when the folder cannot be written to. Removes what a crash left behind. */
  prepare(): Promise<void>;
  /** The files that are there, for `holds`. */
  files(): Promise<Set<string>>;
  /** Null when it is gone. */
  read(ref: PictureRef, width: number): Promise<Buffer | null>;
  write(ref: PictureRef, pictures: Pictures): Promise<void>;
  /** Deletes the pictures that none of these is. */
  keepOnly(refs: readonly PictureRef[]): Promise<number>;
  /**
   * Deletes every version of one title's picture at once — the caller
   * removing it by hand knows neither the version nor that an older one
   * may still be on disk. A removal should not wait for a run (#410).
   */
  remove(ref: Omit<PictureRef, 'version'>): Promise<void>;
  /** Hands over bytes as a file, which the programs that read pictures need. */
  asFile<T>(bytes: Uint8Array, task: (open: OpenPicture) => Promise<T>): Promise<T>;
}

function fileOf({ kind, titleId, type, version }: PictureRef, width: number): string {
  // eslint-disable-next-line security/detect-object-injection -- a key of the table above
  return join(ARTWORK_MODULE[kind], `${kind}-${titleId}-${type}-${version}-${width}.jpg`);
}

export function isInCache(files: ReadonlySet<string>, ref: PictureRef): boolean {
  return ARTWORK_WIDTHS[ref.type].every((width) => files.has(fileOf(ref, width)));
}

export function createArtworkCache(folder: string): ArtworkCache {
  const unfinished = join(folder, 'unfinished');

  async function files(): Promise<Set<string>> {
    const found = new Set<string>();
    for (const module of MODULE_FOLDERS) {
      for (const name of await readdir(join(folder, module)).catch(orNone)) {
        if (NAME.test(name)) found.add(join(module, name));
      }
    }
    return found;
  }

  return {
    files,

    async prepare() {
      await rm(unfinished, { recursive: true, force: true });
      for (const name of [...MODULE_FOLDERS, 'unfinished']) {
        await mkdir(join(folder, name), { recursive: true });
      }
      const test = join(unfinished, randomUUID());
      await writeFile(test, '');
      await rm(test);
    },

    async read(ref, width) {
      try {
        return await readFile(join(folder, fileOf(ref, width)));
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return null;
        throw error;
      }
    },

    async write(ref, pictures) {
      for (const [width, picture] of pictures) {
        // Renamed when it is whole, so that nobody is served half of one.
        const half = join(unfinished, randomUUID());
        await writeFile(half, picture);
        await rename(half, join(folder, fileOf(ref, width)));
      }
    },

    async keepOnly(refs) {
      const kept = new Set(
        refs.flatMap((ref) => ARTWORK_WIDTHS[ref.type].map((width) => fileOf(ref, width))),
      );
      const others = [...(await files())].filter((file) => !kept.has(file));
      for (const file of others) await rm(join(folder, file), { force: true });
      return others.length;
    },

    async remove({ kind, titleId, type }) {
      // eslint-disable-next-line security/detect-object-injection -- a key of the table above
      const module = ARTWORK_MODULE[kind];
      const prefix = `${kind}-${titleId}-${type}-`;
      for (const name of await readdir(join(folder, module)).catch(orNone)) {
        // Only files with one of the names above are Mediarr's to delete.
        if (NAME.test(name) && name.startsWith(prefix)) {
          await rm(join(folder, module, name), { force: true });
        }
      }
    },

    async asFile(bytes, task) {
      const path = join(unfinished, randomUUID());
      await writeFile(path, bytes);
      try {
        return await task(async (read) => {
          const handle = await open(path, 'r');
          try {
            return await read({
              handle,
              size: bytes.byteLength,
              read: async (target, position) =>
                (await handle.read(target, 0, target.length, position)).bytesRead,
            });
          } finally {
            await handle.close();
          }
        });
      } finally {
        await rm(path, { force: true });
      }
    },
  };
}

function orNone(error: unknown): string[] {
  if (errnoCode(error) === 'ENOENT') return [];
  throw error;
}
