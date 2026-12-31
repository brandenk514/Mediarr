import { basename } from 'node:path/posix';
import { albumFolderOf } from '@mediarr/module-music';
import { seriesUnitOf } from '@mediarr/module-tv';
import type { LibraryFileReason, RootFolderModule, UnmatchedEntry } from '@mediarr/shared';
import { parseSeriesIds, titleFolderOf } from '../library-identify/names.js';

export interface UnmatchedFileRow {
  id: string;
  rootFolderId: string;
  rootPath: string;
  module: RootFolderModule;
  /** Relative to the root folder. */
  path: string;
  reason: LibraryFileReason | null;
}

const SHOWN_NAMES = 3;

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** What files have in common that belong to one title, going by their paths. */
function groupOf({ module, path, reason }: UnmatchedFileRow): {
  key: string;
  folder: string;
  name: string | null;
} {
  const alone = { key: `file\0${path}`, folder: folderOf(path), name: null };
  // Their series may be right: what is missing differs for each file.
  if (reason === 'no_episode_number' || reason === 'name_not_utf8') return alone;
  if (module === 'tv') {
    const unit = seriesUnitOf(path, parseSeriesIds);
    return { key: unit.key, folder: unit.folder ?? folderOf(path), name: unit.name };
  }
  if (module === 'music') {
    const folder = albumFolderOf(path);
    return folder === '' ? alone : { key: folder, folder, name: basename(folder) };
  }
  if (module === 'movies') {
    // A disc has many files with names that say nothing.
    const folder = titleFolderOf(path);
    if (folder !== '' && folder !== folderOf(path)) {
      return { key: folder, folder, name: basename(folder) };
    }
  }
  return alone;
}

/** One entry for each file, or for the files of a series, an album or a disc; in the order of the rows. */
export function toEntries(rows: readonly UnmatchedFileRow[]): UnmatchedEntry[] {
  const entries = new Map<string, { entry: UnmatchedEntry; isLoose: boolean }>();
  for (const row of rows) {
    const { key, folder, name } = groupOf(row);
    const id = `${row.module}\0${row.rootFolderId}\0${key}`;
    const known = entries.get(id);
    if (known === undefined) {
      const fileName = basename(row.path);
      entries.set(id, {
        isLoose: name === null || basename(folder) !== name,
        entry: {
          module: row.module,
          fileIds: [row.id],
          name: name ?? fileName,
          path: folder === '' ? row.rootPath : `${row.rootPath}/${folder}`,
          fileNames: [fileName],
          reason: row.reason,
        },
      });
      continue;
    }
    const { entry } = known;
    entry.fileIds.push(row.id);
    if (entry.fileNames.length < SHOWN_NAMES) entry.fileNames.push(basename(row.path));
  }
  return [...entries.values()].map(({ entry, isLoose }) =>
    // One file among others: its own name finds it, not that of its series.
    isLoose && entry.fileIds.length === 1 ? { ...entry, name: entry.fileNames[0]! } : entry,
  );
}
