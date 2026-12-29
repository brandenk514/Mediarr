/**
 * Provider ids in folder and file names (M25, issue #640 — shared with
 * #641 to #643, which the issue builds on the same rules): the tags Plex,
 * Jellyfin and Emby write into library names,
 *
 *   {tmdb-603}   [tmdbid-603]   [tmdbid=603]
 *   {imdb-tt0133093}   [imdbid-tt0133093]   [imdbid=tt0133093]
 *
 * and [tmdb-603], as Sonarr and Radarr name folders for Emby, in any case. The first id of a kind wins — a name carrying several is not
 * ambiguous about which id it carries, only about the tag form. The IMDb
 * rule is the one the TMDB client enforces (#687 review): one pattern the
 * names and the NFO read with and the client sends with, so a tag the
 * client would reject as malformed is never parsed as an id here and made
 * to throw a TypeError into the run. Pure logic, no I/O.
 */

import { IMDb_ID_PATTERN } from '@mediarr/module-movies';

export interface NameIds {
  /** The TMDB movie id the names carry; null when none does. */
  tmdbId: number | null;
  /** The IMDb id the names carry; null when none does. */
  imdbId: string | null;
}

/** The folders a DVD or Blu-ray keeps its files in. */
const DISC_FOLDER = /(?:^|\/)(?:video_ts|bdmv(?:\/stream)?)$/i;

/**
 * The folder that holds the title of a file, relative to the root folder and
 * empty for the root folder itself: the file's own, or for a disc the one
 * that holds the disc.
 */
export function titleFolderOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/'))).replace(DISC_FOLDER, '');
}

const TMDB_PATTERNS: readonly RegExp[] = [
  /\{tmdb-(\d+)\}/i,
  /\[tmdbid-(\d+)\]/i,
  /\[tmdbid=(\d+)\]/i,
  // Any other mix, such as Emby's [tmdb-603].
  /[{[]tmdb(?:id)?[-=](\d+)[}\]]/i,
];
const TVDB_PATTERNS: readonly RegExp[] = [
  /\{tvdb-(\d+)\}/i,
  /\[tvdbid-(\d+)\]/i,
  /\[tvdbid=(\d+)\]/i,
  /[{[]tvdb(?:id)?[-=](\d+)[}\]]/i,
];
const IMDb_PATTERNS: readonly RegExp[] = [
  /\{imdb-(tt\d+)\}/i,
  /\[imdbid-(tt\d+)\]/i,
  /\[imdbid=(tt\d+)\]/i,
  /[{[]imdb(?:id)?[-=](tt\d+)[}\]]/i,
];

/** The largest id the movies table holds (an integer column). */
const MAX_TMDB_ID = 2_147_483_647;

/**
 * The first tag of a kind whose value the rule accepts — a tag whose value
 * fails the rule is not an id the name carries, only noise, and the next
 * form is tried (#687 review).
 */
function firstTag(
  patterns: readonly RegExp[],
  name: string,
  accepts: (value: string) => boolean,
): string | null {
  for (const pattern of patterns) {
    const match = pattern.exec(name);
    if (match === null) continue;
    const value = match[1] ?? '';
    if (accepts(value)) return value;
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
      const found = firstTag(TMDB_PATTERNS, name, (value) => {
        const parsed = Number(value);
        return Number.isInteger(parsed) && parsed > 0 && parsed <= MAX_TMDB_ID;
      });
      if (found !== null) {
        tmdbId = Number(found);
      }
    }
    if (imdbId === null) {
      // The client's rule, verbatim (#687 review): a shape the cross-
      // reference would reject with a TypeError never parses as an id.
      const found = firstTag(IMDb_PATTERNS, name, (value) => IMDb_ID_PATTERN.test(value));
      if (found !== null) imdbId = found;
    }
    if (tmdbId !== null && imdbId !== null) break;
  }
  return { tmdbId, imdbId };
}

/** An id of TheTVDB, which Sonarr puts in the names of series folders (#641). */
export const TVDB_ID_PATTERN = /^[1-9]\d{0,9}$/;

/** The ids in the name of a series folder. */
export function parseSeriesIds(name: string): NameIds & { tvdbId: string | null } {
  return {
    ...parseNameIds([name]),
    tvdbId: firstTag(TVDB_PATTERNS, name, (value) => TVDB_ID_PATTERN.test(value)),
  };
}
