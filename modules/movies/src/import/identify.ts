import {
  clearTitleYearMatch,
  type ClearMatch,
  type LibraryFileCandidate,
  type LibraryFileCandidates,
  type MovieFileQuality,
  type MovieMetadataSearchHit,
} from '@mediarr/shared';
import { toReleaseYear } from '../metadata/refresh.js';
import {
  MovieMetadataError,
  type MovieMetadataErrorReason,
  type MovieMetadataProvider,
} from '../metadata/types.js';
import { qualityRank } from '../quality/grade.js';
import {
  baseStem,
  foldTitle,
  isDiscFileName,
  parseMovieQuality,
  parseMovieTitle,
  parseMovieYear,
} from './filename.js';
import { isLinkedToMovie, resolveByTitle } from './link.js';
import type {
  IdentifiedFileLinkWrite,
  MovieImportStore,
  MovieRow,
  MovieTitleRow,
  MovieVersionFile,
} from './store.js';

/**
 * Movie file identification (M25, issue #640): what a file in a root folder
 * says about which movie it is, turned into a library row — the library
 * import engine's counterpart for files the scanner found, where the engine
 * reads a media server's items. The order is the issue's, and a provider id
 * is identity:
 *
 *   1. the file is already the movie's file — the link stands, and nothing
 *      here ever re-links it (a person's identify or replace-match choice
 *      outlasts every scan); a movie the media server reported matches by
 *      path and carries no file link, and playback needs that link, so it
 *      is set here (#687 review);
 *   2. a TMDB id in the folder or file name, or in the sidecar NFO — no
 *      provider call needed; without one, an IMDb id resolves through the
 *      provider's cross-reference, and a cross-reference that does not know
 *      the id falls through to the title rules like a null answer. An id
 *      adopts before it creates: a title-only row the title rule matches
 *      takes the id, and a duplicate is never the first answer. A row with
 *      another id is another movie, whatever its title;
 *   3. the sidecar NFO's title and year, which outrank the name's;
 *   4. title and year from the folder name and the file name, against the
 *      movies the library tracks — the engine's rules verbatim (#276), so a
 *      library synced from Plex or Jellyfin ends with the same movies. Each
 *      source is a claim of its own title AND year (#687 review): a folder
 *      that names another title than the file ("Action", holding Heat) is
 *      never paired with the file's year, and does not outrank it — see
 *      readIdentity;
 *   5. a TMDB search with the claim's title and year, under the shared
 *      clear-match rule (#640): same title and same year, or one year apart
 *      with nothing else close. The search compares the hit's title AND
 *      its original title (#687 review), and a search that comes back with
 *      nothing clear under the year runs once more without it — TMDB's
 *      year filter can hide a movie it dates one year apart.
 *
 * A clear match links the file; the best-quality file takes the movie's
 * file slot and the rest stay as versions (#640's movie_versions). A file
 * the scanner has marked gone is not a competitor (#687 review): the better
 * of the incoming file and the versions that are still there takes the slot,
 * and the gone file stays as a version, for it may come back. Anything else is recorded as
 * unidentified with the best candidates for #645 — and a provider that
 * cannot be reached leaves the file waiting at its current state for the
 * next run, never recorded as unknown; the run itself ends after several
 * such answers in a row (#687 review), because every file would fail the
 * same way. Without a provider the file's
 * OWN name is the movie's name: a movie is created from it — never from a
 * folder's name, which can hold several different titles — and can be
 * matched later.
 *
 * The title fold (#640, extended by #687 review): scene names are not
 * written the way libraries are ("the matrix" is "The Matrix"), and file
 * names cannot hold every character a library title can, so titles are
 * matched with punctuation, accents and repeated spaces folded away — on
 * both sides, through one function. The fold proves nothing else: the year
 * still breaks remake ties, and a tie that survives stays ambiguous.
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
  /** The name of the folder that holds the title; null in the root folder itself. */
  folderName: string | null;
  /** The file's base name. */
  fileName: string;
  /** Ids parsed from the folder name and then the file name (folder first). */
  nameIds: MovieNameIds;
  /** What the sidecar NFO says, when there is one that parsed. */
  nfo: MovieNfoFacts | null;
}

/**
 * One title-and-year claim a file's sources make (#687 review): the NFO's,
 * the folder's name, or the file's name — each a title and a year of its
 * own, never mixed. `from` says which source made the claim: creation
 * without a provider trusts the file's own alone, because a folder-level
 * `movie.nfo` cannot speak for every file in a folder that holds several
 * titles, and a folder's name can be a collection, not a movie.
 */
interface MovieTitleClaim {
  title: string;
  year: number | null;
  from: 'nfo' | 'folder' | 'file' | 'provider';
  /** Whether the file itself claims the title, alone or with the others. */
  ofFile: boolean;
}

/**
 * What identification settled on. `linked` settles the movie's file slot —
 * `created` says the movie was born here; `version` says the movie already
 * has a better file and this one is kept beside it; `unidentified` records
 * the reason and the best guesses for #645; `waiting` says the provider
 * could not be reached — with the static reason, so the run can end when it
 * cannot be reached at all (#687 review) — and the file keeps its current
 * state for the next run.
 */
export type MovieIdentifyOutcome =
  | { outcome: 'linked'; movieId: string; created: boolean }
  | { outcome: 'version'; movieId: string }
  | { outcome: 'unidentified'; reason: 'no_clear_match'; candidates: LibraryFileCandidates }
  | { outcome: 'waiting'; reason: MovieMetadataErrorReason };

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

/**
 * The first year any claim carries — the NFO's first, then the folder's,
 * then the file's. The id backfill's veto reads it the way the old single
 * identity did (#276: the year is never identity, only a veto).
 */
function firstClaimYear(identity: MovieIdentity): number | null {
  for (const claim of identity.claims) {
    if (claim.year !== null) {
      return claim.year;
    }
  }
  return null;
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
  tmdbId: number | null;
  imdbId: string | null;
  /** The claims in the authority order: the NFO, then the names. */
  claims: MovieTitleClaim[];
}

function readIdentity(evidence: MovieFileEvidence): MovieIdentity {
  // NFO beats the name's tags — curated metadata outranks scene tags.
  // Every source is a claim of its OWN title and year (#687 review): a
  // folder of another title is never paired with the file's year.
  const folderTitle = evidence.folderName === null ? null : parseMovieTitle(evidence.folderName);
  const folderYear = evidence.folderName === null ? null : parseMovieYear(evidence.folderName);
  // A disc's files have the names every disc has: its folder is the title.
  const isDisc = isDiscFileName(evidence.fileName);
  const fileTitle = isDisc ? null : parseMovieTitle(evidence.fileName);
  const fileYear = isDisc ? null : parseMovieYear(evidence.fileName);
  const claims: MovieTitleClaim[] = [];
  const addClaim = (
    from: MovieTitleClaim['from'],
    title: string | null,
    year: number | null,
    ofFile = false,
  ): void => {
    if (title === null) {
      return;
    }
    // A title that IS its year ("1917", "2012") carries no release year:
    // the number belongs to the title — the engine's movieIdentity guard,
    // read against names instead of server titles.
    claims.push({ from, title, year: title === String(year) ? null : year, ofFile });
  };
  addClaim('nfo', evidence.nfo?.title ?? null, evidence.nfo?.year ?? null);
  // A folder that names another title than the file may be a franchise or a
  // genre ("The Matrix", holding Reloaded). It speaks for the file only with
  // a year that the file's does not contradict, and a file that has a year
  // too goes first.
  const sameTitle =
    folderTitle === null || fileTitle === null || foldTitle(folderTitle) === foldTitle(fileTitle);
  if (sameTitle || (folderYear !== null && fileYear === null)) {
    addClaim('folder', folderTitle, folderYear, isDisc);
    addClaim('file', fileTitle, fileYear, true);
  } else {
    addClaim('file', fileTitle, fileYear, true);
    if (folderYear !== null && folderYear === fileYear) {
      addClaim('folder', folderTitle, folderYear);
    }
  }
  // The same title from two sources is one claim (#687 review): "Dune" in
  // the folder and "Dune" in the file is one search, not two — with the
  // first year that a source has. A title that folds to nothing cannot be
  // matched or created by, and is dropped.
  const byTitle = new Map<string, MovieTitleClaim>();
  for (const claim of claims) {
    const folded = foldTitle(claim.title);
    if (folded === '') continue;
    const first = byTitle.get(folded);
    if (first === undefined) {
      byTitle.set(folded, claim);
    } else {
      first.year ??= claim.year;
      first.ofFile ||= claim.ofFile;
    }
  }
  return {
    tmdbId: evidence.nfo?.tmdbId ?? evidence.nameIds.tmdbId,
    imdbId: evidence.nfo?.imdbId ?? evidence.nameIds.imdbId,
    claims: [...byTitle.values()],
  };
}

/**
 * The provider's own title and year for a movie born with an id: nothing
 * corrects a title later, and a file may be called anything. Null when the
 * provider cannot say — the id is enough to go on with the names.
 */
async function providerFacts(
  provider: MovieMetadataProvider | null,
  tmdbId: number,
): Promise<{ title: string; year: number | null } | null> {
  if (provider === null) {
    return null;
  }
  try {
    const movie = await provider.getMovie(tmdbId);
    return movie === null ? null : { title: movie.title, year: toReleaseYear(movie.releaseDate) };
  } catch (error) {
    if (error instanceof MovieMetadataError) {
      return null;
    }
    throw error;
  }
}

/** Whether the grade beats the other; an ungraded file beats nothing. */
function isBetter(a: MovieFileQuality | null, b: MovieFileQuality | null): boolean {
  const rank = a === null ? null : qualityRank(a);
  const other = b === null ? null : qualityRank(b);
  return rank !== null && (other === null || rank < other);
}

/** Gives the movie's file slot to a version; the file it had stays as one. */
async function promoteVersion(
  store: MovieImportStore,
  movie: MovieRow,
  version: MovieVersionFile,
  addedAt: Date,
): Promise<void> {
  await store.linkIdentifiedFile({
    movieId: movie.id,
    libraryFileId: version.libraryFileId,
    filePath: version.filePath,
    quality: version.quality,
    addedAt,
    replacedFile: currentFile(movie),
  });
  await store.removeMovieVersion(movie.id, version.libraryFileId);
}

/**
 * Gives the movie the file. Throws when an admin removed the movie meanwhile
 * (#521): the file then keeps its state, and the next run identifies it again.
 */
async function linkFile(store: MovieImportStore, write: IdentifiedFileLinkWrite): Promise<void> {
  if (!(await store.linkIdentifiedFile(write)) && !(await isLinkedToMovie(store, write))) {
    throw new Error('The movie was removed while its file was being linked');
  }
}

function currentFile(
  movie: MovieRow,
): { libraryFileId: string; quality: MovieFileQuality | null } | null {
  return movie.libraryFileId === null
    ? null
    : { libraryFileId: movie.libraryFileId, quality: movie.quality };
}

/**
 * Gives every movie that lost its file the best version that is still there
 * (#687 review): no new file may ever come to settle it, and until then the
 * movie counts as missing and is downloaded again. Resolves how many.
 */
export async function promoteSurvivingVersions(
  store: MovieImportStore,
  now: () => Date = () => new Date(),
): Promise<number> {
  let promoted = 0;
  for (const movie of await store.findMoviesToPromote()) {
    const version = await store.findVersionToPromote(movie.id);
    if (version === null) continue;
    await promoteVersion(store, movie, version, now());
    promoted += 1;
  }
  return promoted;
}

/**
 * Puts the identified file on the movie: the better grade takes the file
 * slot, and what it replaces stays as a version (#640); a tie or an ungraded
 * file keeps what the movie has, so identification never churns a link. A
 * file the scanner has marked gone (#637) is not a competitor (#687
 * review): the slot goes to the incoming file or to a version that is still
 * there, whichever is better, because a movie that keeps pointing at a gone
 * file counts as missing and would be searched for again. The gone file
 * stays as a version: the scanner does not offer it again when it returns.
 * A provider id the name carries but the row lacks is backfilled
 * set-when-null (#357's rule, and a person's id is never overwritten).
 */
async function settleLink(
  deps: Pick<MovieIdentifyDeps, 'store' | 'now'>,
  evidence: Pick<MovieFileEvidence, 'fileId' | 'filePath' | 'absolutePath'>,
  movie: MovieRow,
  identity: MovieIdentity,
  created: boolean,
): Promise<MovieIdentifyOutcome> {
  const { store } = deps;
  const quality = parseMovieQuality(evidence.filePath);
  const addedAt = (deps.now ?? (() => new Date()))();
  if (
    identity.tmdbId !== null &&
    movie.tmdbId === null &&
    !conflicts(firstClaimYear(identity), movie.year)
  ) {
    await store.backfillMovieTmdbId(movie.id, identity.tmdbId);
  }
  const keepAsVersion = async (): Promise<MovieIdentifyOutcome> => {
    await store.addMovieVersion({ movieId: movie.id, libraryFileId: evidence.fileId, quality });
    return { outcome: 'version', movieId: movie.id };
  };
  if (movie.libraryFileId === null) {
    // A better file that only the media server knows keeps the slot. An
    // equal one is most likely this very file under the server's own path.
    if (movie.mediaItemId !== null && isBetter(movie.quality, quality)) {
      return keepAsVersion();
    }
  } else if (await store.movieFileGone(movie.libraryFileId)) {
    const version = await store.findVersionToPromote(movie.id);
    if (
      version !== null &&
      version.libraryFileId !== evidence.fileId &&
      !isBetter(quality, version.quality)
    ) {
      await promoteVersion(store, movie, version, addedAt);
      return keepAsVersion();
    }
  } else if (!isBetter(quality, movie.quality)) {
    return keepAsVersion();
  }
  await linkFile(store, {
    movieId: movie.id,
    libraryFileId: evidence.fileId,
    filePath: evidence.absolutePath,
    quality,
    addedAt,
    // The replaced file stays as a version of the movie (#640).
    replacedFile: currentFile(movie),
  });
  return { outcome: 'linked', movieId: movie.id, created };
}

/**
 * A search hit scored under the fold (#687 review points 2 and 8): the
 * parsed title is the claim's own, so the shared clear-match rule sees
 * exactly the hits whose title — or original title — folds to it.
 */
interface ScaledHit {
  title: string;
  year: number | null;
  hit: MovieMetadataSearchHit;
}

function scaleHits(hits: readonly MovieMetadataSearchHit[], folded: string): ScaledHit[] {
  const scaled: ScaledHit[] = [];
  for (const hit of hits) {
    // #687 review point 8: a search answered in one language names a movie
    // in another — "Le Fabuleux Destin d'Amélie Poulain" is the movie a
    // search for "Amelie" finds — so the hit's title AND its original
    // title are compared under the fold.
    const forms = [foldTitle(hit.title)];
    if (hit.originalTitle !== null) {
      forms.push(foldTitle(hit.originalTitle));
    }
    if (!forms.includes(folded)) {
      continue;
    }
    scaled.push({ title: folded, year: toReleaseYear(hit.releaseDate), hit });
  }
  return scaled;
}

/**
 * The provider's answer to one search (#640): a miss — `not_found` — is
 * no hits; anything else leaves the file waiting with the static reason.
 */
async function searchOnce(
  provider: MovieMetadataProvider,
  title: string,
  year: number | null,
): Promise<
  { hits: MovieMetadataSearchHit[] } | { waiting: true; reason: MovieMetadataErrorReason }
> {
  try {
    return { hits: await provider.searchMovies(title, year === null ? {} : { year }) };
  } catch (error) {
    if (error instanceof MovieMetadataError && error.reason !== 'not_found') {
      // Unreachable, timed out, quota, a bad key: the file waits and the
      // next run tries it again — never recorded as unknown (#640).
      return { waiting: true, reason: error.reason };
    }
    return { hits: [] };
  }
}

/**
 * One claim's search (#687 review point 9): the year narrows the first
 * search, and when no title of that year comes back the search runs once
 * more without the year — TMDB's year filter can hide a movie it dates one
 * year apart, and the "one year apart" rule never sees it then. Several of
 * that year are an ambiguity that a wider search, with room for only some
 * of them, must not settle.
 */
type ClaimSearch =
  | { hits: MovieMetadataSearchHit[]; clear: ClearMatch<ScaledHit> }
  | { waiting: true; reason: MovieMetadataErrorReason };

async function searchClaim(
  deps: MovieIdentifyDeps,
  folded: string,
  claim: MovieTitleClaim,
): Promise<ClaimSearch> {
  const provider = deps.metadataProvider;
  if (provider === null) {
    return { hits: [], clear: { status: 'none' } };
  }
  const first = await searchOnce(provider, claim.title, claim.year);
  if ('waiting' in first) {
    return { waiting: true, reason: first.reason };
  }
  let hits = first.hits;
  const scaled = scaleHits(hits, folded);
  let clear = clearTitleYearMatch({ title: folded, year: claim.year }, scaled);
  if (
    clear.status !== 'clear' &&
    claim.year !== null &&
    !scaled.some((hit) => hit.year === claim.year)
  ) {
    const retry = await searchOnce(provider, claim.title, null);
    if ('waiting' in retry) {
      return { waiting: true, reason: retry.reason };
    }
    hits = retry.hits;
    clear = clearTitleYearMatch({ title: folded, year: claim.year }, scaleHits(hits, folded));
  }
  return { hits, clear };
}

/**
 * Gives a file to the movie that a person chose for it (#645). Which file
 * plays stays a matter of quality, as for every other version.
 */
export function linkChosenMovieFile(
  deps: Pick<MovieIdentifyDeps, 'store' | 'now'>,
  evidence: Pick<MovieFileEvidence, 'fileId' | 'filePath' | 'absolutePath'>,
  movie: MovieRow,
): Promise<MovieIdentifyOutcome> {
  // The file's own claims do not count: they are what the person corrects.
  return settleLink(deps, evidence, movie, { tmdbId: null, imdbId: null, claims: [] }, false);
}

export async function identifyMovieFile(
  deps: MovieIdentifyDeps,
  evidence: MovieFileEvidence,
): Promise<MovieIdentifyOutcome> {
  const { store } = deps;

  // 1. Already the movie's file: the link stands. Identification never
  //    re-links what an import or a person settled (#640: a choice is
  //    final). The match is the file's own row or its ABSOLUTE path (#687
  //    review): a relative path only identifies a file together with its
  //    root folder, and the same relative path in two folders is two
  //    files. A movie the media server reported matches by that path and
  //    carries no file link — playback needs the link, and the file is
  //    never looked at again, so it is set here (#687 review).
  const existing = await store.findMovieForFile({
    libraryFileId: evidence.fileId,
    absolutePath: evidence.absolutePath,
  });
  if (existing !== null) {
    if (existing.libraryFileId === null) {
      await linkFile(store, {
        movieId: existing.id,
        libraryFileId: evidence.fileId,
        filePath: evidence.absolutePath,
        quality: parseMovieQuality(evidence.filePath),
        addedAt: (deps.now ?? (() => new Date()))(),
        replacedFile: null,
      });
    }
    return { outcome: 'linked', movieId: existing.id, created: false };
  }

  const identity = readIdentity(evidence);

  // 2. A provider id is identity: the name's tag, or the NFO's, outranks
  //    every title rule. A TMDB id needs no call; only without one an
  //    IMDb id resolves through the provider's cross-reference. The id adopts before it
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
  let facts: { title: string; year: number | null } | null = null;
  if (identity.tmdbId === null && identity.imdbId !== null && deps.metadataProvider !== null) {
    let match;
    try {
      match = await deps.metadataProvider.findByImdbId(identity.imdbId);
    } catch (error) {
      if (error instanceof MovieMetadataError) {
        if (error.reason === 'not_found') {
          // #687 review point 1: the cross-reference answered that it does
          // not know the id — the same fall-through as a null answer
          // below, never a wait on an answer that will not come.
          match = null;
        } else {
          // The cross-reference could not answer: the file waits (#640),
          // and the run ends at the reasons that mean the provider itself
          // cannot be reached (#687 review point 10).
          return { outcome: 'waiting', reason: error.reason };
        }
      } else {
        throw error;
      }
    }
    if (match !== null) {
      // The resolved id is the file's identity from here on, and the
      // provider's title and year stand in when the name parsed to none
      // or carried none: the id is the movie's, and so is its name.
      identity.tmdbId = match.tmdbId;
      facts = match;
      if (identity.claims.length === 0) {
        identity.claims.push({
          from: 'provider',
          title: match.title,
          year: match.year,
          ofFile: false,
        });
      } else {
        for (const claim of identity.claims) {
          if (claim.year === null) {
            claim.year = match.year;
          }
        }
      }
      const byId = await store.findMovieByTmdbId(match.tmdbId);
      if (byId !== null) {
        return settleLink(deps, evidence, byId, identity, false);
      }
    }
    // TMDB does not know the id: fall through to the title rules, never guess.
  }

  // 3./4. Title and year against the movies the library tracks: the
  // engine's rules verbatim (#276), under the title fold (#687 review
  // point 2), each claim tried as a title and year of its own. A row with
  // another provider id than the file's is another movie of that title.
  let ambiguousTracked = false;
  const trackedRows: MovieTitleRow[] = [];
  for (const claim of identity.claims) {
    const folded = foldTitle(claim.title);
    const titleMatches = (await store.findMoviesByFoldedTitle(folded)).filter(
      (row) => foldTitle(row.title) === folded && !conflicts(identity.tmdbId, row.tmdbId),
    );
    const trackedId = resolveByTitle(titleMatches, claim.year);
    const tracked =
      trackedId === null
        ? null
        : (titleMatches.find((row) => row.id === trackedId) ?? null);
    if (tracked !== null) {
      return settleLink(deps, evidence, tracked, identity, false);
    }
    for (const row of titleMatches) {
      if (!trackedRows.some((kept) => kept.id === row.id)) {
        trackedRows.push(row);
      }
    }
    // Several same-title rows the claim's year does not separate (#640):
    // a person chooses, and no clear hit beside them settles the rows.
    ambiguousTracked = ambiguousTracked || titleMatches.length > 1;
  }

  // The id is the movie's and nothing is tracked by the title: born here
  // with it, titled by the provider, or else by the first claim, and the
  // last resort keeps a row nameable — a file whose name is all release
  // tokens still gets one.
  if (identity.tmdbId !== null) {
    facts ??= await providerFacts(deps.metadataProvider, identity.tmdbId);
    const born = await store.createMovie({
      title: facts?.title ?? identity.claims[0]?.title ?? baseStem(evidence.fileName),
      tmdbId: identity.tmdbId,
      year: firstClaimYear(identity) ?? facts?.year ?? null,
    });
    return settleLink(deps, evidence, born, identity, true);
  }

  // A title that parses to nothing cannot be searched or created by; with
  // no id either, there is nothing to go on but the reason.
  if (identity.claims.length === 0) {
    return { outcome: 'unidentified', reason: 'no_clear_match', candidates: [] };
  }

  // 5. The provider search, claim by claim. A clear match links — or,
  // when the movie is not tracked yet, is born with the hit's title, id
  // and year. Around tracked rows identification cannot separate it never
  // creates: a person chooses (#645), and the candidates say what the
  // choice is between.
  const searchedHits: MovieMetadataSearchHit[] = [];
  for (const claim of identity.claims) {
    const search = await searchClaim(deps, foldTitle(claim.title), claim);
    if ('waiting' in search) {
      return { outcome: 'waiting', reason: search.reason };
    }
    if (search.clear.status === 'clear') {
      const hit = search.clear.match.hit;
      const byId = await store.findMovieByTmdbId(hit.tmdbId);
      if (byId !== null) {
        return settleLink(deps, evidence, byId, identity, false);
      }
      if (ambiguousTracked) {
        // Same-title rows exist that the id does not pick between: the
        // hit does not settle them, and a new row beside them would
        // (#640: a clear match only). The candidates carry both sides.
        return {
          outcome: 'unidentified',
          reason: 'no_clear_match',
          candidates: [
            ...trackedCandidates(trackedRows),
            ...hitCandidates(search.hits),
          ].slice(0, MAX_CANDIDATES),
        };
      }
      const born = await store.createMovie({
        title: hit.title,
        tmdbId: hit.tmdbId,
        year: search.clear.match.year ?? claim.year,
      });
      return settleLink(deps, evidence, born, identity, true);
    }
    for (const hit of search.hits) {
      if (!searchedHits.some((seen) => seen.tmdbId === hit.tmdbId)) {
        searchedHits.push(hit);
      }
    }
  }

  // No clear match: the best guesses go to #645 — tracked rows first (they
  // can be used as they are), then the search's top hits. Without a
  // provider, the file's OWN name is the movie's name (#640) — but a
  // folder can hold several different titles, and a folder-level movie.nfo
  // cannot speak for every file in it (#687 review point 3): a file whose
  // name parses to nothing stays unidentified rather than born from its
  // folder. Beside same-title rows identification cannot separate, the
  // engine's ambiguous_title: a person chooses, identification does not
  // create. A lone match whose year disagrees is a different movie — the
  // engine's remake, which gets its own row.
  const candidates = [
    ...trackedCandidates(trackedRows),
    ...hitCandidates(searchedHits),
  ].slice(0, MAX_CANDIDATES);
  if (ambiguousTracked) {
    return { outcome: 'unidentified', reason: 'no_clear_match', candidates };
  }
  if (deps.metadataProvider === null) {
    const fileClaim = identity.claims.find((claim) => claim.ofFile);
    if (fileClaim === undefined) {
      return { outcome: 'unidentified', reason: 'no_clear_match', candidates };
    }
    const born = await store.createMovie({
      title: fileClaim.title,
      tmdbId: identity.tmdbId,
      year: fileClaim.year,
    });
    return settleLink(deps, evidence, born, identity, true);
  }
  return { outcome: 'unidentified', reason: 'no_clear_match', candidates };
}