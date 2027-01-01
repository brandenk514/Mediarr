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
import type { AudiobookNameParse } from './folder-name.js';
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
 * Compares two file paths with every number in them as a number (#404
 * review): "Chapter 2" plays before "Chapter 10", and "1-3" before
 * "1-10" — the whole path compares, so the first number alone decides
 * nothing. Paths the collator calls equal compare by their text, so the
 * order never depends on the rows' order in the database.
 */
const PATH_COLLATOR = new Intl.Collator('en', { numeric: true });

/** The facts the play order compares on: where a file sits and what it is numbered. */
export interface AudiobookPlayableFile {
  /** Relative to the root folder. */
  path: string;
  discNumber: number | null;
  trackNumber: number | null;
}

/**
 * Compares two audio files by what plays first: the disc, then the track
 * number, then the whole path with its numbers as numbers, then by path
 * (#404 review). The files that name no track follow the numbered ones;
 * two nulls must not compare as NaN, or the order goes undefined.
 */
function compareAudiobookFiles(a: AudiobookPlayableFile, b: AudiobookPlayableFile): number {
  const disc = (a.discNumber ?? 0) - (b.discNumber ?? 0);
  if (disc !== 0) return disc;
  if (a.trackNumber !== null || b.trackNumber !== null) {
    if (a.trackNumber === null) return 1;
    if (b.trackNumber === null) return -1;
    const track = (a.trackNumber ?? 0) - (b.trackNumber ?? 0);
    if (track !== 0) return track;
    // Equal track numbers ("1-01", "1-02"): on to the paths' numbers.
  }
  const byName = PATH_COLLATOR.compare(a.path, b.path);
  if (byName !== 0) return byName;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/**
 * Orders a book's audio files and numbers the play order from 1 (#404).
 * The grouping orders the files it finds by their names; the read step
 * (#405) orders them again once the files' own tags have spoken — the
 * tags' disc and track numbers stand in for the ones the names carry,
 * and the names stay the fallback the grouping already applied.
 */
export function orderAudiobookFiles<T extends AudiobookPlayableFile>(
  files: readonly T[],
): Array<T & { playOrder: number }> {
  return [...files]
    .sort(compareAudiobookFiles)
    .map((file, index) => ({ ...file, playOrder: index + 1 }));
}

/** A file carrying the play order it is stored at, for a corrected order (#408 review). */
export interface AudiobookStoredPlayableFile extends AudiobookPlayableFile {
  /** The stored play order; null for a file that never got one. */
  storedPlayOrder: number | null;
}

/**
 * Orders a book's audio files by the play order a hand corrected (#408
 * review): the stored order is the order, and a file that carries no
 * number — the row that never got one — sits at the end, by its path,
 * the way the names order. The numbers are assigned from 1 again, so the
 * corrected order and the stored one agree file for file: a book whose
 * order is locked reads, and builds its chapters, in the order that
 * plays — the tags refine disc and track without reordering it.
 */
export function orderAudiobookFilesByStoredOrder<T extends AudiobookStoredPlayableFile>(
  files: readonly T[],
): Array<T & { playOrder: number }> {
  return [...files]
    .sort((a, b) => {
      if (a.storedPlayOrder !== b.storedPlayOrder) {
        if (a.storedPlayOrder === null) return 1;
        if (b.storedPlayOrder === null) return -1;
        return a.storedPlayOrder - b.storedPlayOrder;
      }
      const byName = PATH_COLLATOR.compare(a.path, b.path);
      if (byName !== 0) return byName;
      return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
    })
    .map((file, index) => ({ ...file, playOrder: index + 1 }));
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

/**
 * What the folder tree says about a book (#404): the folder name's own
 * tokens, the author folder above it and the series folder above that, by
 * their depth. The grouping builds its groups with it, and the read step
 * (#405) reads a book's stored path with it again, so the fold's
 * folder-names source always says what the folder says — whatever an
 * earlier scan wrote over it.
 */
function folderNaming(
  segments: readonly string[],
  options: AudiobookGroupOptions,
): { parsed: AudiobookNameParse; authors: string[]; series: string | null } {
  const name = segments[segments.length - 1] ?? '';
  const { author, series } = foldersAbove(segments);
  const parsed = parseAudiobookName(name, {
    subtitleFromFolder: options.subtitleFromFolder,
    // A sequence number is a series position only inside a series folder;
    // without one, "Vol 3" stays part of the title (#404).
    allowSequence: series !== null,
  });
  return {
    parsed,
    authors: splitCredits(author ?? ''),
    series: series === null || series.trim() === '' ? null : series.trim(),
  };
}

/** What a book's folder says about it, for the read step's fold (#405). */
export interface AudiobookFolderFacts {
  parsed: AudiobookNameParse;
  /** The author folder's names, in credit order; empty when the tree names none. */
  authors: string[];
  /** The series folder's name; null when the book sits in no series folder. */
  series: string | null;
}

/**
 * Reads what the folder a book sits in says about it, from the book's
 * stored path (#405): the same rules the grouping applies, so the fold's
 * folder-names source says what the folder says whatever an earlier scan
 * wrote. A loose file's book is named by its file, and the folders above
 * it name no credit (#404). A path that no longer sits under its root
 * folder reads as the folder its own name carries — a stale row says what
 * it can, and the next grouping corrects it.
 */
export function parseAudiobookFolderPath(
  input: { rootPath: string; bookPath: string; audioPaths: readonly string[] },
  options: AudiobookGroupOptions,
): AudiobookFolderFacts {
  const prefix = `${input.rootPath}/`;
  const relative = input.bookPath.startsWith(prefix)
    ? input.bookPath.slice(prefix.length)
    : input.bookPath;
  if (input.audioPaths.length === 1 && input.audioPaths[0] === relative) {
    const name = relative.split('/').pop() ?? relative;
    return {
      parsed: parseAudiobookName(stemOf(name), {
        subtitleFromFolder: options.subtitleFromFolder,
        allowSequence: false,
      }),
      authors: [],
      series: null,
    };
  }
  return folderNaming(relative.split('/'), options);
}

/**
 * The disc and track numbers a file's path names (#405 review): the
 * track from the file's own leading number, the disc from the nearest
 * folder above it that names one — the rules the grouping applied, read
 * from the path alone, so the read step's fallback says what the file is
 * named now, whatever an earlier name carried. A file that sits directly
 * in the root folder is the book's title, not a track, the way the
 * grouping treats a loose file (#404).
 */
export function parseAudiobookPathNumbers(path: string): {
  discNumber: number | null;
  trackNumber: number | null;
} {
  const segments = path.split('/');
  const name = segments.pop() ?? '';
  // The disc of the nearest folder above that names one: a folder that
  // names none keeps the disc the folder above it had — the walk the
  // grouping's collectFiles applies, from the nearest folder out.
  let discNumber: number | null = null;
  for (const segment of [...segments].reverse()) {
    const disc = parseDiscFolderName(segment);
    if (disc !== null) {
      discNumber = disc;
      break;
    }
  }
  return {
    discNumber,
    trackNumber: segments.length === 0 ? null : parseTrackNumber(name),
  };
}

function bookFolder(
  folderPath: string,
  segments: readonly string[],
  node: FolderNode,
  options: AudiobookGroupOptions,
  out: AudiobookGroup[],
): void {
  const { parsed, authors, series } = folderNaming(segments, options);
  const found: FoundFile[] = [];
  collectFiles(folderPath, node, null, found);
  // The tracks play in disc order, then track number, then by the whole
  // path with its numbers as numbers, then by path (#404 review); the
  // files that do not play follow the audio in the list, without a play
  // order.
  const audio = found.filter(({ role }) => role === 'audio');
  const files: AudiobookGroupFile[] = orderAudiobookFiles(audio).map((file) => ({
    path: file.path,
    role: file.role,
    discNumber: file.discNumber,
    trackNumber: file.trackNumber,
    playOrder: file.playOrder,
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
    authors,
    narrators: parsed.narrators,
    series,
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