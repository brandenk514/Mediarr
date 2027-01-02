import { posix } from 'node:path';
import { parseDiscFolderName } from '@mediarr/module-audiobooks';
import { discFolderNumber } from '@mediarr/module-music';
import type { ArtworkKind, ArtworkType } from '@mediarr/shared';
import { titleFolderOf } from '../library-identify/names.js';

/** Where in the media folders the pictures of a title can be (issue #644), by the names alone. */

/** The files of one title in one folder. */
export interface TitleFolder {
  rootPath: string;
  /** Relative to the root folder; empty for the root folder itself. */
  folder: string;
  /** Some of the files, relative to the root folder. */
  files: readonly string[];
}

export interface PictureFolder {
  rootPath: string;
  folder: string;
  /** Names without extension, best first, in lower case. */
  names: readonly string[];
}

const NAMES: Record<ArtworkKind, Partial<Record<ArtworkType, readonly string[]>>> = {
  album: { cover: ['cover', 'folder', 'front'] },
  book: { cover: ['cover', 'folder', 'front'] },
  audiobook: { cover: ['cover', 'folder', 'front'] },
  // No author entry: author images come from the provider and the hand
  // only (#410), never from a folder's files.
  audiobookAuthor: {},
  artist: { cover: ['artist', 'folder', 'poster', 'cover'] },
  movie: {
    cover: ['poster', 'folder', 'cover'],
    backdrop: ['fanart', 'backdrop'],
  },
  series: {
    cover: ['poster', 'folder', 'cover'],
    backdrop: ['fanart', 'backdrop'],
  },
};
/** What follows the name of the title's file, such as `Heat (1995)-poster.jpg`. */
const AFTER_FILE_NAME: Partial<Record<ArtworkKind, Record<ArtworkType, string>>> = {
  movie: { cover: '-poster', backdrop: '-fanart' },
  book: { cover: '', backdrop: '' },
};
const EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif'];

/** Every folder that this one is in, itself first, without the root folder. */
function upwards(folder: string): string[] {
  const folders: string[] = [];
  for (let at = folder; at !== '' && at !== '.'; at = posix.dirname(at)) folders.push(at);
  return folders;
}

const parentOf = (folder: string) => upwards(folder)[1] ?? '';

/** The album's folder, for one of its discs such as `Album/CD1`. */
const albumFolderOf = (folder: string) =>
  discFolderNumber(posix.basename(folder)) === null ? folder : parentOf(folder);

/**
 * Knows which folders hold the files of one title only. A `cover.jpg` in any
 * other says nothing about which title it belongs to.
 */
export class FolderOwners {
  readonly #owners = new Map<string, string | null>();

  add(owner: string, { rootPath, folder }: Pick<TitleFolder, 'rootPath' | 'folder'>): void {
    for (const above of upwards(folder)) {
      const key = `${rootPath}\0${above}`;
      const known = this.#owners.get(key);
      this.#owners.set(key, known === undefined || known === owner ? owner : null);
    }
  }

  isOnly(owner: string, rootPath: string, folder: string): boolean {
    return folder !== '' && this.#owners.get(`${rootPath}\0${folder}`) === owner;
  }
}

/** The folders to look in, best first. For an artist, `titleFolders` are those of the albums. */
export function pictureFolders(
  title: { kind: ArtworkKind; id: string },
  type: ArtworkType,
  titleFolders: readonly TitleFolder[],
  owners: FolderOwners,
): PictureFolder[] {
  const found = new Map<string, { rootPath: string; folder: string; names: Set<string> }>();
  function add(rootPath: string, folder: string, names: readonly string[]): void {
    if (names.length === 0) return;
    const key = `${rootPath}\0${folder}`;
    const entry = found.get(key) ?? {
      rootPath,
      folder,
      names: new Set<string>(),
    };
    for (const name of names) entry.names.add(name);
    found.set(key, entry);
  }
  /* eslint-disable security/detect-object-injection -- keys of the tables above */
  const names = NAMES[title.kind][type] ?? [];
  const after = AFTER_FILE_NAME[title.kind]?.[type];
  /* eslint-enable security/detect-object-injection */
  for (const { rootPath, folder, files } of titleFolders) {
    if (after !== undefined) {
      const own = files.map((file) => `${posix.parse(file).name}${after}`.toLowerCase());
      add(rootPath, folder, own);
    }
    for (const place of placesOf(title.kind, folder)) {
      if (owners.isOnly(title.id, rootPath, place)) add(rootPath, place, names);
    }
  }
  return [...found.values()].map((entry) => ({
    ...entry,
    names: [...entry.names],
  }));
}

function placesOf(kind: ArtworkKind, folder: string): string[] {
  switch (kind) {
    case 'album':
      return [...new Set([folder, albumFolderOf(folder)])];
    case 'artist':
      return [parentOf(albumFolderOf(folder))];
    case 'series':
      // From the series' own folder down to that of the season.
      return upwards(folder).reverse();
    case 'movie':
      return [titleFolderOf(`${folder}/`)];
    case 'book':
      return [folder];
    case 'audiobook':
      // The cover sits in the book's folder, or above the disc folders
      // inside it (#410), the way an album's cover does.
      return parseDiscFolderName(posix.basename(folder)) === null
        ? [folder]
        : [...new Set([folder, parentOf(folder)])];
    case 'audiobookAuthor':
      return [];
  }
}

/** Which of the files in a folder are pictures with one of these names, best first. */
export function picturesAmong(files: readonly string[], names: readonly string[]): string[] {
  const byName = new Map<string, string>();
  for (const file of files.toSorted()) {
    const lower = file.toLowerCase();
    if (!byName.has(lower)) byName.set(lower, file);
  }
  return names.flatMap((name) =>
    EXTENSIONS.flatMap((extension) => byName.get(`${name}.${extension}`) ?? []),
  );
}
