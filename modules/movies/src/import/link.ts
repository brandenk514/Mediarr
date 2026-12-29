import { parseMovieQuality } from './filename.js';
import type { MovieImportStore, MovieRow } from './store.js';

/**
 * Links a file an import placed to its movie row (#639) — the import-time
 * counterpart of the engine's movie match: the same certainty rules on the
 * same inputs, minus the create. A movie is never born here; identification
 * from a file's name and tags (#640-#643) is what settles titles the
 * library does not track yet, and #645 is where they surface.
 *
 * The quality grades from the RELEASE name — the client-reported path —
 * because the placed name renders without quality tokens (the naming
 * formats have no placeholders for them). The release name is the only
 * moment those tokens exist.
 */

export interface ImportedMovieFileLink {
  /** The library_files row of the placed file. */
  libraryFileId: string;
  /** The placed path inside the root folder. */
  filePath: string;
  /** The client-reported release path — attribution and quality source. */
  releasePath: string;
  /** The grabbed release's title: grades the file when its own name doesn't (#595). */
  releaseTitle?: string | null;
  /** The title attribution parsed from the release name (#32). */
  title: string;
  /** The release year parsed from it; null when the name carries none. */
  year: number | null;
  /** The movie the grab recorded (#29), when the download was grabbed for one. */
  movieId: string | null;
}

/** Whether both sides carry the value and disagree; a missing one proves nothing. */
function conflicts(a: number | null, b: number | null): boolean {
  return a !== null && b !== null && a !== b;
}

/**
 * The engine's title rules (#276) without the create: a lone match stands
 * unless its tracked year disagrees with the release's — the year is never
 * identity, only a tie-break and a veto. Several matches are broken by the
 * known year; a tie that survives it stays unmatched, never a coin flip.
 *
 * Exported for the identification rules (#640), which match files against
 * tracked movies by the same rules.
 */
export function resolveByTitle(candidates: MovieRow[], year: number | null): string | null {
  if (candidates.length === 1) {
    const candidate = candidates[0] ?? null;
    if (candidate !== null && !conflicts(year, candidate.year)) {
      return candidate.id;
    }
    return null;
  }
  if (candidates.length > 1) {
    const withYear = year === null ? [] : candidates.filter((row) => row.year === year);
    if (withYear.length === 1) {
      return withYear[0]?.id ?? null;
    }
  }
  return null;
}

/**
 * Whether a movie has the file, after a link that wrote nothing. That is so
 * when the movie had it already, and when an admin removed the movie meanwhile
 * (#521). Only the first may settle the file: nothing looks again at a file
 * that counts as identified.
 */
export async function isLinkedToMovie(
  store: Pick<MovieImportStore, 'findMovieForFile'>,
  { libraryFileId, filePath }: { libraryFileId: string; filePath: string },
): Promise<boolean> {
  return (await store.findMovieForFile({ libraryFileId, absolutePath: filePath })) !== null;
}

export async function linkImportedMovieFile(
  store: MovieImportStore,
  link: ImportedMovieFileLink,
): Promise<boolean> {
  // The grab's movie outranks the title parse: it was recorded when the
  // download was pushed. Its row can be gone by now: copying takes a while.
  const movieId =
    link.movieId ?? resolveByTitle(await store.findMoviesByTitle(link.title), link.year);
  if (movieId === null) {
    return false;
  }
  const written = await store.linkImportedFile({
    movieId,
    libraryFileId: link.libraryFileId,
    filePath: link.filePath,
    quality:
      parseMovieQuality(link.releasePath) ?? parseMovieQuality(link.releaseTitle ?? ''),
    addedAt: new Date(),
  });
  return written || isLinkedToMovie(store, link);
}