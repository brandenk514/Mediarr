/**
 * Provider ids in folder and file names (M25, issue #640 — shared with
 * #641 to #643, which the issue builds on the same rules): the tags Plex
 * and Jellyfin write into library names,
 *
 *   {tmdb-603}   [tmdbid-603]   {imdb-tt0133093}   [imdbid-tt0133093]
 *
 * in any case. The first id of a kind wins — a name carrying several is not
 * ambiguous about which id it carries, only about the tag form. Pure logic,
 * no I/O.
 */

export interface NameIds {
  /** The TMDB movie id the names carry; null when none does. */
  tmdbId: number | null;
  /** The IMDb id the names carry; null when none does. */
  imdbId: string | null;
}

const TMDB_PATTERNS: readonly RegExp[] = [/\{tmdb-(\d+)\}/i, /\[tmdbid-(\d+)\]/i];
const IMDb_PATTERNS: readonly RegExp[] = [/\{imdb-(tt\d+)\}/i, /\[imdbid-(tt\d+)\]/i];

/** The largest id the movies table holds (an integer column). */
const MAX_TMDB_ID = 2_147_483_647;

function firstTag(patterns: readonly RegExp[], name: string): string | null {
  for (const pattern of patterns) {
    const match = pattern.exec(name);
    if (match !== null) return match[1] ?? null;
  }
  return null;
}

/**
 * The ids the given names carry, scanned in order — the folder's name
 * before the file's (#640): the first name carrying an id of a kind wins
 * that kind.
 */
export function parseNameIds(names: readonly (string | null)[]): NameIds {
  let tmdbId: number | null = null;
  let imdbId: string | null = null;
  for (const name of names) {
    if (name === null) continue;
    if (tmdbId === null) {
      const found = firstTag(TMDB_PATTERNS, name);
      if (found !== null) {
        const parsed = Number(found);
        if (Number.isInteger(parsed) && parsed > 0 && parsed <= MAX_TMDB_ID) {
          tmdbId = parsed;
        }
      }
    }
    if (imdbId === null) {
      const found = firstTag(IMDb_PATTERNS, name);
      if (found !== null) imdbId = found;
    }
    if (tmdbId !== null && imdbId !== null) break;
  }
  return { tmdbId, imdbId };
}