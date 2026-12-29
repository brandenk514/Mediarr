import {
  clearTitleYearMatch,
  type LibraryFileCandidate,
  type LibraryFileCandidates,
  type MovieMetadataSearchHit,
} from '@mediarr/shared';
import { toReleaseYear } from '../metadata/refresh.js';
import { MovieMetadataError, type MovieMetadataProvider } from '../metadata/types.js';
import { qualityRank } from '../quality/grade.js';
import { baseStem, parseMovieQuality, parseMovieTitle, parseMovieYear } from './filename.js';
import { resolveByTitle } from './link.js';
import type { MovieImportStore, MovieRow, MovieTitleRow } from './store.js';

/**
 * Movie file identification (M25, issue #640): what a file in a root folder
 * says about which movie it is, turned into a library row — the library
 * import engine's counterpart for files the scanner found, where the engine
 * reads a media server's items. The order is the issue's, and a provider id
 * is identity:
 *
 *   1. the file is already the movie's file — the link stands, and nothing
 *      here ever re-links it (a person's identify or replace-match choice
 *      outlasts every scan);
 *   2. a TMDB id in the folder or file name, or in the sidecar NFO — no
 *      provider call needed; an IMDb id resolves through the provider's
 *      cross-reference. An id adopts before it creates: a title-only row
 *      the title rule matches takes the id, and a duplicate is never the
 *      first answer;
 *   3. the sidecar NFO's title and year, which outrank the name's;
 *   4. title and year from the folder name, then the file name, against the
 *      movies the library tracks — the engine's rules verbatim (#276), so a
 *      library synced from Plex or Jellyfin ends with the same movies;
 *   5. a TMDB search with the title and year, under the shared clear-match
 *      rule (#640): same title and same year, or one year apart with
 *      nothing else close.
 *
 * A clear match links the file; the best-quality file takes the movie's
 * file slot and the rest stay as versions (#640's movie_versions). Anything
 * else is recorded as unidentified with the best candidates for #645 — and
 * a provider that cannot be reached leaves the file waiting at its current
 * state for the next run, never recorded as unknown. Without a provider the
 * file's own name is the movie's name: a movie is created from it, and can
 * be matched later.
 *
 * The title fold (#640): scene names are not written the way libraries are
 * ("the matrix" is "The Matrix"), so tracked titles are matched case-folded
 * — both sides lowercase. The fold proves nothing else: the year still
 * breaks remake ties, and a tie that survives stays ambiguous.
 */

/** What the sidecar NFO says about the file (#640), once it parsed. */
export interface MovieNfoFacts {
  tmdbId: number | null;
  imdbId: string | null;
  title: string | null;
  year: number | null;
}

/** The provider ids a file's folder or name carries (#640's shared rules). */
export interface MovieNameIds {
  tmdbId: number | null;
  imdbId: string | null;
}

/** What one file's name, tags and path say about it — the raw facts. */
export interface MovieFileEvidence {
  /** The library_files row being identified. */
  fileId: string;
  /** The path inside the root folder. */
  filePath: string;
  /** The root folder path + filePath — what a media server reports for it. */
  absolutePath: string;
  /** The immediate parent folder's name; null in the root folder itself. */
  folderName: string | null;
  /** The file's base name. */
  fileName: string;
  /** Ids parsed from the folder name and then the file name (folder first). */
  nameIds: MovieNameIds;
  /** What the sidecar NFO says, when there is one that parsed. */
  nfo: MovieNfoFacts | null;
}

/**
 * What identification settled on. `linked` settles the movie's file slot —
 * `created` says the movie was born here; `version` says the movie already
 * has a better file and this one is kept beside it; `unidentified` records
 * the reason and the best guesses for #645; `waiting` says the provider
 * could not be reached and the file keeps its current state for the next
 * run.
 */
export type MovieIdentifyOutcome =
  | { outcome: 'linked'; movieId: string; created: boolean }
  | { outcome: 'version'; movieId: string }
  | { outcome: 'unidentified'; reason: 'no_clear_match'; candidates: LibraryFileCandidates }
  | { outcome: 'waiting' };

export interface MovieIdentifyDeps {
  store: MovieImportStore;
  /** Null without a TMDB API key (#640): files are created from their names then. */
  metadataProvider: MovieMetadataProvider | null;
  /** The identification moment; it lands as the movie's add date (#638's rule). */
  now?: () => Date;
}

/** Whether both sides carry the value and disagree; a missing one proves nothing (#276). */
function conflicts(a: number | null, b: number | null): boolean {
  return a !== null && b !== null && a !== b;
}

/** The case fold tracked titles and scene names are matched under (#640). */
function foldTitle(title: string): string {
  return title.toLowerCase();
}

/** The best guesses for #645: tracked rows first — they can be used as they are. */
function trackedCandidates(rows: readonly MovieTitleRow[]): LibraryFileCandidate[] {
  return rows.slice(0, MAX_CANDIDATES).map((row) => ({
    tmdbId: null,
    movieId: row.id,
    title: row.title,
    year: row.year,
  }));
}

function hitCandidates(hits: readonly MovieMetadataSearchHit[]): LibraryFileCandidate[] {
  return hits.slice(0, MAX_CANDIDATES).map((hit) => ({
    tmdbId: hit.tmdbId,
    movieId: null,
    title: hit.title,
    year: toReleaseYear(hit.releaseDate),
  }));
}

/** A bounded handful, never a search dump (#645's "best guesses"). */
const MAX_CANDIDATES = 5;

/** What the file's name, tags and NFO say about which movie it is. */
interface MovieIdentity {
  /** The title to match and create by; null when nothing parses. */
  title: string | null;
  year: number | null;
  tmdbId: number | null;
  imdbId: string | null;
}

function readIdentity(evidence: MovieFileEvidence): MovieIdentity {
  // NFO beats the name's tags, and the folder's name beats the file's —
  // curated metadata outranks scene tags, and the folder is the wider claim.
  const folderTitle = evidence.folderName === null ? null : parseMovieTitle(evidence.folderName);
  const folderYear = evidence.folderName === null ? null : parseMovieYear(evidence.folderName);
  const fileTitle = parseMovieTitle(evidence.fileName);
  const fileYear = parseMovieYear(evidence.fileName);
  const title = evidence.nfo?.title ?? folderTitle ?? fileTitle;
  let year = evidence.nfo?.year ?? folderYear ?? fileYear;
  // A title that IS its year ("1917", "2012") carries no release year: the
  // number belongs to the title — the engine's movieIdentity guard, read
  // against names instead of server titles.
  if (title !== null && year !== null && title === String(year)) {
    year = null;
  }
  return {
    title,
    year,
    tmdbId: evidence.nfo?.tmdbId ?? evidence.nameIds.tmdbId,
    imdbId: evidence.nfo?.imdbId ?? evidence.nameIds.imdbId,
  };
}

/**
 * Puts the identified file on the movie: the better grade takes the file
 * slot, and what it replaces stays as a version (#640); a tie or an ungraded
 * file keeps what the movie has, so identification never churns a link. A
 * provider id the name carries but the row lacks is backfilled set-when-null
 * (#357's rule, and a person's id is never overwritten).
 */
async function settleLink(
  deps: MovieIdentifyDeps,
  evidence: MovieFileEvidence,
  movie: MovieRow,
  identity: MovieIdentity,
  created: boolean,
): Promise<MovieIdentifyOutcome> {
  const { store } = deps;
  const quality = parseMovieQuality(evidence.filePath);
  if (movie.libraryFileId === null) {
    await store.linkIdentifiedFile({
      movieId: movie.id,
      libraryFileId: evidence.fileId,
      filePath: evidence.filePath,
      quality,
      addedAt: (deps.now ?? (() => new Date()))(),
      replacedFile: null,
    });
  } else {
    const incoming = quality === null ? null : qualityRank(quality);
    const current = movie.quality === null ? null : qualityRank(movie.quality);
    const better = incoming !== null && (current === null || incoming < current);
    if (better) {
      await store.linkIdentifiedFile({
        movieId: movie.id,
        libraryFileId: evidence.fileId,
        filePath: evidence.filePath,
        quality,
        addedAt: (deps.now ?? (() => new Date()))(),
        // The replaced file stays as a version of the movie (#640).
        replacedFile: { libraryFileId: movie.libraryFileId, quality: movie.quality },
      });
    } else {
      await store.addMovieVersion({
        movieId: movie.id,
        libraryFileId: evidence.fileId,
        quality,
      });
      return { outcome: 'version', movieId: movie.id };
    }
  }
  if (
    identity.tmdbId !== null &&
    movie.tmdbId === null &&
    !conflicts(identity.year, movie.year)
  ) {
    await store.backfillMovieTmdbId(movie.id, identity.tmdbId);
  }
  return { outcome: 'linked', movieId: movie.id, created };
}

/** The search result, or that the provider could not be reached (#640). */
type MovieSearch = { hits: MovieMetadataSearchHit[] } | { waiting: true };

async function searchByTitleYear(
  deps: MovieIdentifyDeps,
  title: string,
  year: number | null,
): Promise<MovieSearch> {
  const provider = deps.metadataProvider;
  if (provider === null) return { hits: [] };
  try {
    return { hits: await provider.searchMovies(title, year === null ? {} : { year }) };
  } catch (error) {
    if (error instanceof MovieMetadataError && error.reason !== 'not_found') {
      // Unreachable, timed out, quota, a bad key: the file waits and the
      // next run tries it again — never recorded as unknown (#640).
      return { waiting: true };
    }
    return { hits: [] };
  }
}

export async function identifyMovieFile(
  deps: MovieIdentifyDeps,
  evidence: MovieFileEvidence,
): Promise<MovieIdentifyOutcome> {
  const { store } = deps;

  // 1. Already the movie's file: the link stands. Identification never
  //    re-links what an import or a person settled (#640: a choice is final).
  const existing = await store.findMovieForFile({
    libraryFileId: evidence.fileId,
    filePaths: [evidence.absolutePath, evidence.filePath],
  });
  if (existing !== null) {
    return { outcome: 'linked', movieId: existing.id, created: false };
  }

  const identity = readIdentity(evidence);

  // 2. A provider id is identity: the name's tag, or the NFO's, outranks
  //    every title rule. A TMDB id needs no call; an IMDb id resolves
  //    through the provider's cross-reference. The id adopts before it
  //    creates: a title-only row the title rule matches takes the id (the
  //    backfill in settleLink), and only a library that tracks nothing by
  //    the title is born with the id — after the title rule, so a
  //    duplicate is never the first answer (#640: a synced library ends
  //    with the same movies).
  if (identity.tmdbId !== null) {
    const byId = await store.findMovieByTmdbId(identity.tmdbId);
    if (byId !== null) {
      return settleLink(deps, evidence, byId, identity, false);
    }
  }
  if (identity.imdbId !== null && deps.metadataProvider !== null) {
    let match;
    try {
      match = await deps.metadataProvider.findByImdbId(identity.imdbId);
    } catch (error) {
      if (error instanceof MovieMetadataError) {
        // The cross-reference could not answer: the file waits (#640).
        return { outcome: 'waiting' };
      }
      throw error;
    }
    if (match !== null) {
      // The resolved id is the file's identity from here on, and the
      // provider's title and year stand in when the name parsed to none
      // or carried none: the id is the movie's, and so is its name.
      identity.tmdbId = match.tmdbId;
      identity.title ??= match.title;
      identity.year ??= match.year;
      const byId = await store.findMovieByTmdbId(match.tmdbId);
      if (byId !== null) {
        return settleLink(deps, evidence, byId, identity, false);
      }
    }
    // TMDB does not know the id: fall through to the title rules, never guess.
  }

  // 3./4. Title and year against the movies the library tracks: the
  // engine's rules verbatim (#276), under the case fold (#640).
  const folded = identity.title === null ? null : foldTitle(identity.title);
  const titleMatches =
    folded === null ? [] : (await store.findMoviesByFoldedTitle(folded)).filter(
      (row) => foldTitle(row.title) === folded,
    );
  const trackedId = folded === null ? null : resolveByTitle(titleMatches, identity.year);
  const tracked =
    trackedId === null
      ? null
      : (titleMatches.find((row) => row.id === trackedId) ?? null);
  if (tracked !== null) {
    return settleLink(deps, evidence, tracked, identity, false);
  }

  // The id is the movie's and nothing is tracked by the title: born here
  // with it, titled by whatever the name parsed to — the last resort keeps
  // a row nameable, and a file whose name is all release tokens still gets
  // one.
  if (identity.tmdbId !== null) {
    const born = await store.createMovie({
      title: identity.title ?? baseStem(evidence.fileName),
      tmdbId: identity.tmdbId,
      year: identity.year,
    });
    return settleLink(deps, evidence, born, identity, true);
  }

  // A title that parses to nothing cannot be searched or created by; with
  // no id either, there is nothing to go on but the reason.
  if (identity.title === null) {
    return { outcome: 'unidentified', reason: 'no_clear_match', candidates: [] };
  }

  // 5. The provider search. A clear match links — or, when the movie is not
  // tracked yet, is born with the hit's title, id and year. Around tracked
  // rows identification cannot separate it never creates: a person chooses
  // (#645), and the candidates say what the choice is between.
  const search = await searchByTitleYear(deps, identity.title, identity.year);
  if ('waiting' in search) {
    return { outcome: 'waiting' };
  }
  const scored = search.hits.map((hit) => ({
    title: foldTitle(hit.title),
    year: toReleaseYear(hit.releaseDate),
    hit,
  }));
  const clear = clearTitleYearMatch({ title: folded ?? identity.title, year: identity.year }, scored);
  const ambiguousTracked = titleMatches.length > 1;
  if (clear.status === 'clear') {
    const hit = clear.match.hit;
    const byId = await store.findMovieByTmdbId(hit.tmdbId);
    if (byId !== null) {
      return settleLink(deps, evidence, byId, identity, false);
    }
    if (ambiguousTracked) {
      // Same-title rows exist that the id does not pick between: the hit
      // does not settle them, and a new row beside them would (#640: a
      // clear match only). The candidates carry both sides.
      return {
        outcome: 'unidentified',
        reason: 'no_clear_match',
        candidates: [...trackedCandidates(titleMatches), ...hitCandidates(search.hits)].slice(
          0,
          MAX_CANDIDATES,
        ),
      };
    }
    const born = await store.createMovie({
      title: hit.title,
      tmdbId: hit.tmdbId,
      year: clear.match.year ?? identity.year,
    });
    return settleLink(deps, evidence, born, identity, true);
  }

  // No clear match: the best guesses go to #645 — tracked rows first (they
  // can be used as they are), then the search's top hits. Without a
  // provider, the file's own name is the movie's name (#640) — except
  // beside same-title rows identification cannot separate, which is the
  // engine's ambiguous_title: a person chooses, identification does not
  // create. A lone match whose year disagrees is a different movie — the
  // engine's remake, which gets its own row.
  const candidates = [
    ...trackedCandidates(titleMatches),
    ...hitCandidates(search.hits),
  ].slice(0, MAX_CANDIDATES);
  if (ambiguousTracked) {
    return { outcome: 'unidentified', reason: 'no_clear_match', candidates };
  }
  if (deps.metadataProvider === null) {
    const born = await store.createMovie({
      title: identity.title,
      tmdbId: identity.tmdbId,
      year: identity.year,
    });
    return settleLink(deps, evidence, born, identity, true);
  }
  return { outcome: 'unidentified', reason: 'no_clear_match', candidates };
}