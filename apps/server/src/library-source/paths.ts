import type { MatchedModule } from '@mediarr/shared';

/**
 * Finding the files of a media server in the media folders (issue #646). Both
 * see the same files, often under different paths: `/data/movies/Heat/Heat.mkv`
 * here can be `/media/movies/Heat/Heat.mkv` there. Only paths are compared.
 */

export interface OldPath {
  /** The row of the library that has this path. */
  id: string;
  path: string;
}

export interface FolderFile {
  id: string;
  /** The media folder it is in. */
  root: string;
  /** Relative to the media folder. */
  path: string;
}

/** One start of the old paths, and the media folder that takes its place. */
export interface PathMapping {
  from: string;
  to: string;
  files: number;
}

export interface PathMatches {
  /** The file of each row that has one. */
  files: Map<string, string>;
  /** Those that led to a file, the most used first. */
  mappings: PathMapping[];
}

/** As the paths of the media folders are written. */
export function normalizePath(path: string): string {
  // A server on Windows writes `D:\Movies\Heat.mkv` or `\\nas\movies\Heat.mkv`.
  // Elsewhere a backslash is a character like any other.
  const slashed = /^(?:[A-Za-z]:\\|\\\\)/.test(path) ? path.replaceAll('\\', '/') : path;
  // macOS writes é as two characters, and Linux mostly as one.
  return slashed.normalize('NFC');
}

/** How many names the two paths have in common, counted from the end. */
function commonEnding(a: string, b: string): number {
  const [left, right] = [a.split('/'), b.split('/')];
  let same = 0;
  while (same < left.length && same < right.length && left.at(-1 - same) === right.at(-1 - same)) {
    same += 1;
  }
  return same;
}

const isBareName = (path: string) => !path.includes('/');
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

interface Candidate {
  fileId: string;
  /** How much of the old path's end the file has, its media folder included. */
  ending: number;
  from: string;
  to: string;
  isBare: boolean;
}

const keyOf = ({ from, to }: Pick<Candidate, 'from' | 'to'>) => JSON.stringify([from, to]);

/**
 * An old path belongs to the file with the same path. Otherwise it has to end
 * with the whole path of the file inside its media folder. Less than that is no
 * proof: every series has a `Season 01/S01E01.mkv`.
 */
export function matchPaths(
  module: MatchedModule,
  olds: readonly OldPath[],
  files: readonly FolderFile[],
  /** Rows whose file is known already: they show which folder is which. */
  known: readonly OldPath[] = [],
): PathMatches {
  const byFullPath = new Map<string, string>();
  const byRelativePath = new Map<string, FolderFile[]>();
  for (const file of files) {
    const path = normalizePath(file.path);
    byFullPath.set(`${normalizePath(file.root)}/${path}`, file.id);
    const same = byRelativePath.get(path);
    if (same === undefined) byRelativePath.set(path, [{ ...file, path }]);
    else same.push({ ...file, path });
  }

  function candidatesOf(path: string): Candidate[] {
    const found: Candidate[] = [];
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
      for (const file of byRelativePath.get(path.slice(slash + 1)) ?? []) {
        found.push({
          fileId: file.id,
          ending: commonEnding(path, `${normalizePath(file.root)}/${file.path}`),
          from: path.slice(0, slash),
          to: file.root,
          isBare: isBareName(file.path),
        });
      }
    }
    return found;
  }

  const rows = olds.map(({ id, path }) => {
    const normal = normalizePath(path);
    const exact = byFullPath.get(normal);
    return { id, path: normal, exact, candidates: exact === undefined ? candidatesOf(normal) : [] };
  });

  // Every file found under a new start is a vote for that start.
  const votes = new Map<string, { files: Set<string>; hasFolders: boolean }>();
  function vote(candidate: Candidate) {
    const key = keyOf(candidate);
    const of = votes.get(key) ?? { files: new Set<string>(), hasFolders: false };
    of.files.add(candidate.fileId);
    of.hasFolders ||= !candidate.isBare;
    votes.set(key, of);
  }
  for (const { candidates } of rows) candidates.forEach(vote);
  for (const { path } of known) candidatesOf(normalizePath(path)).forEach(vote);
  const votesFor = (candidate: Candidate) => votes.get(keyOf(candidate))!;

  // A file in the media folder itself has only its name to go by. That of a
  // movie or a book says what it is; "01 - Intro.flac" does not.
  const pathsOfName = new Map<string, Set<string>>();
  for (const { path } of rows) {
    const name = nameOf(path);
    pathsOfName.set(name, (pathsOfName.get(name) ?? new Set()).add(path));
  }
  const isNameEnough = (path: string) =>
    (module === 'movies' || module === 'books') && pathsOfName.get(nameOf(path))?.size === 1;

  // Two media folders can have a file under the same path, such as `movies` and
  // `movies-4k`. The one in the folder that is called the same is meant, then the
  // one under the start with more votes. When that says nothing, neither is.
  const compare = (a: Candidate, b: Candidate) =>
    b.ending - a.ending || votesFor(b).files.size - votesFor(a).files.size;
  const chosen = new Map<string, Candidate>();
  for (const { path, candidates } of rows) {
    const [best, second] = candidates
      .filter((one) => !one.isBare || votesFor(one).hasFolders || isNameEnough(path))
      .sort(compare);
    if (best === undefined || (second !== undefined && compare(best, second) === 0)) continue;
    chosen.set(path, best);
  }

  // One file cannot be two: the path under the start with more votes has it,
  // and nobody when they are equal.
  const claims = new Map<string, { path: string; votes: number; isTied: boolean }>();
  for (const { path, exact } of rows) {
    if (exact !== undefined) claims.set(exact, { path, votes: Infinity, isTied: false });
  }
  for (const [path, candidate] of chosen) {
    const own = votesFor(candidate).files.size;
    const other = claims.get(candidate.fileId);
    if (other === undefined || other.votes < own) {
      claims.set(candidate.fileId, { path, votes: own, isTied: false });
    } else if (other.votes === own) {
      other.isTied = true;
    }
  }

  const matches = new Map<string, string>();
  const used = new Map<string, PathMapping & { paths: Set<string> }>();
  for (const { id, path, exact } of rows) {
    if (exact !== undefined) {
      matches.set(id, exact);
      continue;
    }
    const candidate = chosen.get(path);
    if (candidate === undefined) continue;
    const claim = claims.get(candidate.fileId)!;
    if (claim.path !== path || claim.isTied) continue;
    matches.set(id, candidate.fileId);
    const key = keyOf(candidate);
    const { from, to } = candidate;
    const mapping = used.get(key) ?? { from, to, files: 0, paths: new Set<string>() };
    mapping.paths.add(path);
    used.set(key, mapping);
  }
  return {
    files: matches,
    mappings: [...used.values()]
      .map(({ from, to, paths }) => ({ from, to, files: paths.size }))
      .sort((a, b) => b.files - a.files || (a.from < b.from ? -1 : 1)),
  };
}

const isUnder = (path: string, folder: string) =>
  path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);

/** The deepest folder that all of the files are in. */
function commonFolder(paths: readonly string[]): string {
  let common = paths[0]!.split('/').slice(0, -1);
  for (const path of paths) {
    const parts = path.split('/').slice(0, -1);
    let same = 0;
    while (same < common.length && common[same] === parts[same]) same += 1;
    common = common.slice(0, same);
  }
  return common.join('/') || '/';
}

/** A file of the media server: where it is there, and whether Mediarr has it. */
export interface ServerFile {
  path: string;
  /** Its library there; null once that is gone. */
  libraryId: string | null;
  /** The media folder that has it; null when none has. */
  foundIn: string | null;
}

export interface ServerFolder {
  path: string;
  files: number;
  found: number;
  mediaFolder: string | null;
}

/**
 * The folders of the media server that the files are in. The server names those
 * of most libraries; otherwise what the files of a library have in common does.
 */
export function serverFolders(
  files: readonly ServerFile[],
  /** The folders of each library, as far as the server told. */
  locations: ReadonlyMap<string, readonly string[]>,
): ServerFolder[] {
  const byFolder = new Map<string, ServerFile[]>();
  const add = (folder: string, file: ServerFile) => {
    const others = byFolder.get(folder);
    if (others === undefined) byFolder.set(folder, [file]);
    else others.push(file);
  };
  const unplaced = new Map<string | null, ServerFile[]>();
  for (const file of files) {
    const [folder] = (file.libraryId === null ? [] : (locations.get(file.libraryId) ?? []))
      .filter((location) => isUnder(file.path, location))
      .sort((a, b) => b.length - a.length);
    if (folder !== undefined) add(folder, file);
    else if (unplaced.has(file.libraryId)) unplaced.get(file.libraryId)!.push(file);
    else unplaced.set(file.libraryId, [file]);
  }
  for (const rest of unplaced.values()) {
    const folder = commonFolder(rest.map(({ path }) => path));
    for (const file of rest) add(folder, file);
  }
  return [...byFolder]
    .map(([path, inside]) => {
      const found = new Map<string, number>();
      for (const { foundIn } of inside) {
        if (foundIn !== null) found.set(foundIn, (found.get(foundIn) ?? 0) + 1);
      }
      const [most] = [...found].sort((a, b) => b[1] - a[1]);
      return {
        path,
        files: inside.length,
        found: [...found.values()].reduce((sum, count) => sum + count, 0),
        mediaFolder: most?.[0] ?? null,
      };
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}
