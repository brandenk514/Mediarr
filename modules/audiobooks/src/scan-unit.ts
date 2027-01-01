/**
 * The scan unit of an audiobook folder (#406): the folder a change inside a
 * book belongs to. The folder watcher (#647) scans the unit once the folder
 * has been quiet, so a book copied in slowly is scanned once, whole, when
 * the copy is complete — and a change below a disc folder scans the book the
 * discs are part of, the way #404's grouping treats a disc as one of its
 * book's folders.
 */

import { parseDiscFolderName } from './folder-name.js';

/**
 * Maps a folder — relative to an audiobook root folder, '' for the root
 * itself — to the folder its changes scan: the folder above the deepest
 * disc-named one in the path, the book the discs belong to. A folder that
 * names no disc is its own unit: the book itself when it holds audio, an
 * author or series folder otherwise — a scan of it covers what is below,
 * and the grouping reads every row of the root folder whatever a scan
 * covered (#404), so a book whose audio sits in several folders stays one
 * book. A disc-named folder directly in the root folder is its own unit:
 * #404's grouping makes it the book itself when it holds audio, and walks
 * below it to the book when it does not — the root folder's own scan stays
 * for the loose files it names.
 */
export function audiobookScanUnit(folder: string): string {
  if (folder === '') return '';
  const segments = folder.split('/');
  // The deepest folder that names a disc: the book is the folder above it.
  // Index 0 is left out — a disc name at the root level is the case the
  // docblock above covers, and the root folder's own scan would answer it.
  for (let i = segments.length - 1; i > 0; i -= 1) {
    if (parseDiscFolderName(segments[i] ?? '') !== null) {
      return segments.slice(0, i).join('/');
    }
  }
  return folder;
}