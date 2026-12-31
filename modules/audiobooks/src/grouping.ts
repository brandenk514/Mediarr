/**
 * Book grouping (M24, issue #404) — pure logic, no I/O.
 *
 * The scanner (#637/#661) walks the root folders and records the files of
 * an audiobooks root folder; this turns those files into books, the way
 * audiobookshelf does:
 *   - one folder is one book: a folder holding audio files is a book, and
 *     so is a folder whose audio sits entirely in disc folders (`CD1`,
 *     `Disc 2`) — those folders are then its discs;
 *   - a single audio file directly in the root folder is also a book, and
 *     its file name is its title;
 *   - the folders above the book are its author and series —
 *     `Author/Series/Title`, `Author/Title` and `Title` — by their depth,
 *     and the book's own folder name carries the rest (#404's naming
 *     rules, in folder-name.ts).
 *
 * Files whose extension names no role are not this module's to group;
 * covers, sidecars and ebook editions ride along with their book, and the
 * folders that hold none of them stay ungrouped — a book is audio.
 */

import type { AudiobookFileRole } from '@mediarr/shared';
import { parseAudiobookFileRole } from './file-types.js';
import {
  parseAudiobookName,
  parseDiscFolderName,
  parseTrackNumber,
  splitCredits,
} from './folder-name.js';

/** A file of a grouped book, with the facts the scan adds to its library row. */
export interface AudiobookGroupFile {
  /** Relative to the root folder. */
  path: string;
  role: AudiobookFileRole;
  /** The disc folder the file sits in; null for the files that sit in none. */
  discNumber: number | null;
  /** The file's leading track number; null when the name starts with none. */
  trackNumber: number | null;
  /** The track's position in the book across discs, first is 1; null for the files that do not play. */
  playOrder: number | null;
}

/** One book the scan found, ready to write. */
export interface AudiobookGroup {
  /** The book's folder, relative to the root folder; '' for a loose-file book. */
  folder: string;
  /** The loose file's path; null unless the book is a single file in the root folder. */
  looseFile: string | null;
  title: string;
  subtitle: string | null;
  /** The ASIN the folder names; null when it names none. */
  asin: string | null;
  /** The published year the folder names; null when it names none. */
  year: number | null;
  /** The series sequence; set only for a book in a series folder (#404). */
  sequence: string | null;
  /** The author folder's names, in credit order (#404 review); empty when the tree names none. */
  authors: string[];
  /** The narrators the folder names, in credit order; empty when it names none. */
  narrators: string[];
  /** The series folder's name; null when the book sits in no series folder. */
  series: string | null;
  files: AudiobookGroupFile[];
}

export interface AudiobookGroupOptions {
  /** `Title - Subtitle` is a subtitle only behind this setting (#404); off by default. */
  subtitleFromFolder: boolean;
}

interface FolderNode {
  /** The files directly in the folder, by path. */
  files: Map<string, { role: AudiobookFileRole; name: string }>;
  /** The folders directly in it. */
  folders: Map<string, FolderNode>;
  /** Whether audio files sit directly in the folder. */
  hasDirectAudio: boolean;
  /** Whether audio files sit in the folder or anywhere below it. */
  audioBelow: boolean;
}

/** A file on the way to a book's file list, before its disc and track are settled. */
interface FoundFile {
  path: string;
  role: AudiobookFileRole;
  /** The disc of the nearest folder above that names one; null when none does. */
  discNumber: number | null;
  /** The file's leading track number; null when the name starts with none. */
  trackNumber: number | null;
}

function stemOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * The first number a file's name holds, as a number (#404 review); null
 * when the name holds none. The extension stays out of it: "Chapter 10"
 * holds the number 10, whatever the extension.
 */
function nameNumber(path: string): number | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const match = /(\d+(?:\.\d+)?)/.exec(stemOf(name));
  if (match === null) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/**
 * Compares two files by the numbers their names hold, as numbers (#404
 * review): "Chapter 2" plays before "Chapter 10". Names that hold no
 * number, or hold the same one, compare equal — the path then decides,
 * so the order never depends on the rows' order in the database.
 */
function compareNameNumbers(a: string, b: string): number {
  const left = nameNumber(a);
  const right = nameNumber(b);
  if (left === null || right === null) return 0;
  return left === right ? 0 : left < right ? -1 : 1;
}

/** The folders above a book folder, by depth: `Author/Series/Title` and below it. */
function foldersAbove(segments: readonly string[]): { author: string | null; series: string | null } {
  const depth = segments.length;
  if (depth <= 1) return { author: null, series: null };
  if (depth === 2) return { author: segments[0] ?? null, series: null };
  // Deeper than the pattern: the two folders above the book are the author
  // and the series, whatever else nests between them.
  return { author: segments[depth - 3] ?? null, series: segments[depth - 2] ?? null };
}

function collectFiles(
  folderPath: string,
  node: FolderNode,
  inheritedDisc: number | null,
  out: FoundFile[],
): void {
  for (const [path, file] of node.files) {
    out.push({
      path,
      role: file.role,
      discNumber: inheritedDisc,
      trackNumber: parseTrackNumber(file.name),
    });
  }
  for (const [name, child] of node.folders) {
    // The disc of the nearest folder above that names one: a folder that
    // names none keeps the disc its parent had.
    const disc = parseDiscFolderName(name) ?? inheritedDisc;
    collectFiles(folderPath === '' ? name : `${folderPath}/${name}`, child, disc, out);
  }
}

function bookFolder(
  folderPath: string,
  segments: readonly string[],
  node: FolderNode,
  options: AudiobookGroupOptions,
  out: AudiobookGroup[],
): void {
  const name = segments[segments.length - 1] ?? '';
  const { author, series } = foldersAbove(segments);
  // A sequence number is a series position only inside a series folder;
  // without one, "Vol 3" stays part of the title (#404).
  const parsed = parseAudiobookName(name, {
    subtitleFromFolder: options.subtitleFromFolder,
    allowSequence: series !== null,
  });
  const found: FoundFile[] = [];
  collectFiles(folderPath, node, null, found);
  // The tracks play in disc order, then track number, then by the numbers
  // their names hold, then by path (#404 review); the files that do not
  // play follow the audio in the list, without a play order.
  const audio = found.filter(({ role }) => role === 'audio');
  audio.sort((a, b) => {
    const disc = (a.discNumber ?? 0) - (b.discNumber ?? 0);
    if (disc !== 0) return disc;
    // The files that name no track follow the numbered ones; two nulls
    // must not compare as NaN, or the order goes undefined.
    if (a.trackNumber !== null || b.trackNumber !== null) {
      if (a.trackNumber === null) return 1;
      if (b.trackNumber === null) return -1;
      const track = (a.trackNumber ?? 0) - (b.trackNumber ?? 0);
      if (track !== 0) return track;
      // Equal track numbers ("1-01", "1-02"): on to the names' numbers.
    }
    const byName = compareNameNumbers(a.path, b.path);
    if (byName !== 0) return byName;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  const files: AudiobookGroupFile[] = audio.map((file, index) => ({
    path: file.path,
    role: file.role,
    discNumber: file.discNumber,
    trackNumber: file.trackNumber,
    playOrder: index + 1,
  }));
  const others = found.filter(({ role }) => role !== 'audio');
  others.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const file of others) {
    files.push({ path: file.path, role: file.role, discNumber: null, trackNumber: null, playOrder: null });
  }
  out.push({
    folder: folderPath,
    looseFile: null,
    title: parsed.title,
    subtitle: parsed.subtitle,
    asin: parsed.asin,
    year: parsed.year,
    sequence: parsed.sequence,
    authors: splitCredits(author ?? ''),
    narrators: parsed.narrators,
    series: series === null || series.trim() === '' ? null : series.trim(),
    files,
  });
}

/** Marks, bottom-up, which folders hold audio directly or below them. */
function markAudioBelow(node: FolderNode): boolean {
  const direct = Array.from(node.files.values()).some(({ role }) => role === 'audio');
  let below = direct;
  for (const child of node.folders.values()) {
    if (markAudioBelow(child)) below = true;
  }
  node.hasDirectAudio = direct;
  node.audioBelow = below;
  return below;
}

/**
 * Whether every folder below that holds audio names a disc — then a
 * folder holding no audio of its own is a book whose discs are those
 * folders, not a shelf to walk through. A folder below with no audio at
 * all names nothing and disqualifies nothing.
 */
function discShelf(node: FolderNode): boolean {
  for (const [name, child] of node.folders) {
    if (child.audioBelow && parseDiscFolderName(name) === null) return false;
  }
  return true;
}

/**
 * Groups the files of one root folder into books. `paths` are the root
 * folder's recorded file paths — the present ones: a file the last scan
 * that completed did not find leaves its book to the store's missing marks
 * (#404: books are flagged, never deleted).
 */
export function groupAudiobookFiles(
  paths: readonly string[],
  options: AudiobookGroupOptions,
): AudiobookGroup[] {
  const root: FolderNode = { files: new Map(), folders: new Map(), hasDirectAudio: false, audioBelow: false };
  for (const path of paths) {
    const role = parseAudiobookFileRole(path);
    if (role === null) continue;
    const segments = path.split('/');
    const name = segments.pop() ?? '';
    let node = root;
    for (const segment of segments) {
      let child = node.folders.get(segment);
      if (child === undefined) {
        child = { files: new Map(), folders: new Map(), hasDirectAudio: false, audioBelow: false };
        node.folders.set(segment, child);
      }
      node = child;
    }
    node.files.set(path, { role, name });
  }
  markAudioBelow(root);

  const groups: AudiobookGroup[] = [];
  // A single audio file directly in the root folder is a book of its own,
  // named by its file; the files beside it belong to no book.
  for (const [path, file] of root.files) {
    if (file.role !== 'audio') continue;
    const parsed = parseAudiobookName(stemOf(file.name), {
      subtitleFromFolder: options.subtitleFromFolder,
      allowSequence: false,
    });
    groups.push({
      folder: '',
      looseFile: path,
      title: parsed.title,
      subtitle: parsed.subtitle,
      asin: parsed.asin,
      year: parsed.year,
      sequence: null,
      authors: [],
      narrators: parsed.narrators,
      series: null,
      files: [{ path, role: 'audio', discNumber: null, trackNumber: null, playOrder: 1 }],
    });
  }
  // One folder is one book. A folder holding audio is a book; a folder
  // that holds none but whose audio sits entirely in disc folders is a
  // book of those discs; anything else with audio below it is not a book,
  // and the walk goes down to the folder that holds the audio.
  const visit = (folderPath: string, segments: readonly string[], node: FolderNode): void => {
    if (!node.audioBelow) return;
    if (node.hasDirectAudio || discShelf(node)) {
      bookFolder(folderPath, segments, node, options, groups);
      return;
    }
    for (const [name, child] of node.folders) {
      visit(folderPath === '' ? name : `${folderPath}/${name}`, [...segments, name], child);
    }
  };
  for (const [name, child] of root.folders) {
    visit(name, [name], child);
  }
  groups.sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));
  return groups;
}