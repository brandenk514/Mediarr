import {
  clearTitleYearMatch,
  foldTitle,
  type BookEditionMetadata,
  type BookMetadataSearchHit,
  type LibraryFileCandidate,
  type LibraryFileCandidates,
  type LibraryFileReason,
} from '@mediarr/shared';
import {
  BooksMetadataError,
  type BooksMetadataErrorReason,
  type BooksMetadataProvider,
} from '../metadata/types.js';
import { parseBookFormat, parseBookPath, parseBookQuality } from './filename.js';
import { foldAuthorName, turnPlacedName, type BookIdentifyStore } from './identify-store.js';
import { resolveByTitle } from './link.js';
import type { BookRow } from './store.js';

/**
 * Book file identification (M25, issue #643): what a file in a root folder
 * says about which book it is, turned into library rows. The order is the
 * issue's:
 *
 *   1. the file is already an edition's file — the link stands, and nothing
 *      here ever re-links it (a person's identify or replace-match choice
 *      outlasts every scan). A row with a path and no link matches by
 *      the ABSOLUTE path — the file link is what the has-file rule and
 *      playback read, so it is set here (the movies rule, #687 review), and
 *      the row's book stays: what the library says outranks a guess;
 *   2. a damaged file is recorded with its reason (#643): the container
 *      could not be read, and a sidecar that parsed still speaks for the
 *      file — one without, there is nothing to go on but the reason. The
 *      scan goes on past it;
 *   3. an ISBN is identity — the engine's rule (#175): exactly one tracked
 *      book carrying it wins; a tie or a miss falls through, never a coin
 *      flip. The provider's edition under the ISBN (#596 review's lookup)
 *      then adopts by work key or edition key before it creates, with the
 *      provider's title and year;
 *   4. the author and title against the books the library tracks — the
 *      engine's rules verbatim (#175), each claimed author tried in order.
 *      A surviving tie stays ambiguous, never a coin flip;
 *   5. the OpenLibrary search with the claim's title and author, under the
 *      shared clear-match rule (#640): the hit's title must fold to the
 *      claim's AND its author names must carry the claimed author — the
 *      issue's "title and author when the match is clear". A clear match
 *      adopts by key or creates with the provider's title.
 *
 * The claims merge field by field before any of it: the sidecar
 * (metadata.opf, <stem>.opf) outranks the file's own container, which
 * outranks the path — a curated sidecar is a person's work, the package
 * document is the publisher's, and the path is the fallback "as today".
 * The year alone goes the other way: the folder's outranks the file's,
 * because an EPUB often carries the year of its own edition while the
 * folder's "(1813)" is the book's. A
 * file whose container could not be read falls to the sidecar and the path
 * like any other hole; one that cannot be read at all and has no sidecar
 * is recorded `unreadable_file` and the scan goes on past it (#643). And
 * a PDF whose own details led to no match goes back to the path before it
 * is given up on (#643 review): the authoring tool's title names nothing,
 * the folder's does.
 *
 * MOBI and AZW3 carry no header reader in this slice, and that is the
 * issue's own escape hatch ("header if a small reader is enough, else the
 * path"): the two reference parsers disagree on the classic layout's title
 * offsets, and the Kindle variants in the wild (FLIS/FCIS wrappers) match
 * neither — a misparsed title is a wrong name in a library that matches on
 * title and author, which is worse than the path's name. EPUB and PDF
 * carry readers (reading/zip.ts + reading/opf.ts, reading/pdf.ts), and the
 * reader's limits — entry count, entry sizes, inflated output — are what
 * make `unreadable_file` mean what it says.
 *
 * A provider that cannot be reached leaves the file waiting at its current
 * state for the next run, never recorded as unknown; the run itself ends
 * after several such answers in a row (#687 review's rule, which the job
 * counts). Without a clear match the best candidates ride for #645 —
 * tracked rows first (they can be used as they are), then the search's top
 * hits. Identification never creates beside same-title rows it cannot
 * separate: a person chooses. A title with no author beside it is not
 * searched — OpenLibrary's index answers a bare title with every book that
 * shares one, and the clear-match rule's author side has nothing to hold
 * on; the candidates say so.
 */

/**
 * What a file's own container and its sidecar say about the book (#643),
 * in the shape the rules merge: an EPUB package document or a Calibre
 * sidecar fills every field, a PDF's details fill title and author.
 * `source` says which reader produced it.
 */
export interface BookFileDetails {
  title: string | null;
  authors: string[];
  isbn10: string | null;
  isbn13: string | null;
  /** Read, not matched on, not persisted (#44: the library has no slot). */
  language: string | null;
  /** Read, not matched on, not persisted (#44). */
  series: string | null;
  /** Read, not matched on, not persisted (#44). */
  publisher: string | null;
  year: number | null;
  source: 'opf' | 'pdf' | 'mobi';
}

/** What one file's container, sidecar and path say about it — the raw facts. */
export interface BookFileEvidence {
  /** The library_files row being identified. */
  fileId: string;
  /** The path inside the root folder. */
  filePath: string;
  /** The root folder path + filePath — the absolute path every row carries. */
  absolutePath: string;
  /** metadata.opf / <stem>.opf beside the file, when one parsed with facts. */
  sidecar: BookFileDetails | null;
  /** The file's own details, when a reader found any. */
  file: BookFileDetails | null;
  /**
   * 'unreadable' when the file is a known ebook format its container could
   * not be parsed — damaged, or beyond the reader's limits (#643). The
   * sidecar, when one parsed, still speaks for the file.
   */
  fileStatus: 'ok' | 'unreadable';
}

/**
 * What identification settled on. `linked` settles the file's edition row —
 * `created` says the book was born here; `unidentified` records the reason
 * and the best guesses for #645; `waiting` says the provider could not be
 * reached — with the static reason, so the run can end when it cannot be
 * reached at all (#687 review) — and the file keeps its current state for
 * the next run.
 */
export type BookIdentifyOutcome =
  | { outcome: 'linked'; bookId: string; created: boolean }
  | {
      outcome: 'unidentified';
      reason: Extract<LibraryFileReason, 'no_clear_match' | 'unreadable_file'>;
      candidates: LibraryFileCandidates;
    }
  | { outcome: 'waiting'; reason: BooksMetadataErrorReason };

export interface BookIdentifyDeps {
  store: BookIdentifyStore;
  /** OpenLibrary — always present: it needs no key (#43). */
  provider: BooksMetadataProvider;
  /** The identification moment; it lands as the edition's add date (#638's rule). */
  now?: () => Date;
}

/** A bounded handful, never a search dump (#645's "best guesses"). */
const MAX_CANDIDATES = 5;

/** What the file's sources say about the book, merged (#643). */
interface BookIdentity {
  title: string | null;
  /** Claimed authors in authority order: the sidecar's, the file's, the path's. */
  authors: string[];
  isbn10: string | null;
  isbn13: string | null;
  year: number | null;
}

function firstText(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    if (value !== null && value !== undefined && value !== '') {
      return value;
    }
  }
  return null;
}

function readIdentity(evidence: BookFileEvidence): BookIdentity {
  const { sidecar, file } = evidence;
  const path = parseBookPath(evidence.filePath);
  const authors: string[] = [];
  const claimed = [...(sidecar?.authors ?? []), ...(file?.authors ?? []), path.author];
  for (const author of claimed) {
    const trimmed = author?.trim() ?? '';
    if (trimmed !== '' && !authors.includes(trimmed)) {
      authors.push(trimmed);
    }
  }
  return {
    title: firstText(sidecar?.title, file?.title, path.title),
    authors,
    isbn10: firstText(sidecar?.isbn10, file?.isbn10),
    isbn13: firstText(sidecar?.isbn13, file?.isbn13),
    year: sidecar?.year ?? path.bookYear ?? file?.year ?? null,
  };
}

/** The best guesses for #645: tracked rows first — they can be used as they are. */
function trackedCandidates(rows: readonly BookRow[]): LibraryFileCandidate[] {
  return rows.slice(0, MAX_CANDIDATES).map((row) => ({
    tmdbId: null,
    movieId: null,
    bookId: row.id,
    // The tracked row's own work key is not carried in a BookRow, and #645
    // links a tracked guess by its id — the key would ride along nowhere.
    workKey: null,
    title: row.title,
    year: row.year,
  }));
}

function hitCandidates(hits: readonly BookMetadataSearchHit[]): LibraryFileCandidate[] {
  return hits.slice(0, MAX_CANDIDATES).map((hit) => ({
    tmdbId: null,
    movieId: null,
    bookId: null,
    // An edition-type hit carries no work key: the candidate is the title
    // and year alone, and #645's choice re-searches from there.
    workKey: hit.workKey,
    title: hit.title,
    year: hit.firstPublishYear,
  }));
}

/**
 * The provider's answer to one call (#643): a miss — `not_found` — is null,
 * the fall-through; anything else leaves the file waiting with the static
 * reason, so the run can end when the provider cannot be reached at all
 * (#687 review's rule, which the job counts).
 */
async function providerCall<T>(
  call: () => Promise<T>,
): Promise<{ value: T | null } | { waiting: BooksMetadataErrorReason }> {
  try {
    return { value: await call() };
  } catch (error) {
    if (error instanceof BooksMetadataError && error.reason !== 'not_found') {
      return { waiting: error.reason };
    }
    return { value: null };
  }
}

/**
 * The OpenLibrary search query (#643): title and author qualifiers — the
 * issue's "title and author". A quote inside a value is replaced with a
 * space rather than escaped: a qualifier the index cannot parse answers
 * nothing, and nothing is the honest answer to a name it cannot express.
 */
function searchQuery(title: string, author: string): string {
  const clean = (value: string): string => value.replaceAll('"', ' ').trim();
  return `title:"${clean(title)}" author:"${clean(author)}"`;
}

/**
 * A search hit scored under the fold (#643): the shared clear-match rule
 * compares titles as given, so the fold is applied here — and the author
 * filter is #643's own: the hit's title must fold to the claim's AND one
 * of its author names must name the claimed author. Authors fold with
 * foldAuthorName, the fold the library's own author lookup uses (#707
 * second review, point 2): "Herbert, Frank" and "Frank Herbert" are one
 * author, and a title fold reads their comma as two names.
 */
interface ScaledHit {
  title: string;
  year: number | null;
  hit: BookMetadataSearchHit;
}

function scaleHits(
  hits: readonly BookMetadataSearchHit[],
  foldedTitle: string,
  foldedAuthor: string,
): ScaledHit[] {
  const scaled: ScaledHit[] = [];
  if (foldedAuthor === '') {
    // "????" folds to nothing: it names nobody, so no hit carries it.
    return scaled;
  }
  for (const hit of hits) {
    if (foldTitle(hit.title) !== foldedTitle) {
      continue;
    }
    if (!hit.authorNames.some((name) => foldAuthorName(name) === foldedAuthor)) {
      continue;
    }
    scaled.push({ title: foldedTitle, year: hit.firstPublishYear, hit });
  }
  return scaled;
}

/**
 * OpenLibrary lists many classics more than once: several works with the
 * same title, author and year, one of them with nearly all the editions
 * (live-checked 2027-01-01: "Pride and Prejudice" 1813 is there with 4051,
 * 132, 14 and 5). Those are one book, so the work with the most editions
 * is it. It must have the most of ALL the hits, not only of its year: a
 * file's edition year can fit stray duplicates of a later year, and the
 * largest of those is still not the book. Null when nothing stands out.
 */
function mostEditionsOfYear(scaled: readonly ScaledHit[], year: number | null): ScaledHit | null {
  if (year === null) {
    return null;
  }
  const count = (candidate: ScaledHit): number => candidate.hit.editionCount ?? 0;
  const most = Math.max(...scaled.map(count));
  const top = scaled.filter((candidate) => count(candidate) === most);
  const [only] = top;
  return most > 0 && top.length === 1 && only !== undefined && only.year === year ? only : null;
}

/**
 * Puts the identified file on the book: one edition row per file (#639's
 * rule), carrying the ISBNs the file's facts proved and the edition key the
 * match proved. A book removed meanwhile (#521) fails the insert on its FK
 * — the file keeps its state, and the next run identifies it again, like
 * every other failure the job skips past.
 */
async function settleLink(
  deps: Pick<BookIdentifyDeps, 'store' | 'now'>,
  evidence: BookFileEvidence,
  identity: BookIdentity,
  bookId: string,
  editionKey: string | null,
  created: boolean,
): Promise<BookIdentifyOutcome> {
  await deps.store.linkEditionFile({
    bookId,
    libraryFileId: evidence.fileId,
    filePath: evidence.absolutePath,
    format: parseBookFormat(evidence.filePath),
    quality: parseBookQuality(evidence.filePath),
    addedAt: (deps.now ?? (() => new Date()))(),
    isbn10: identity.isbn10,
    isbn13: identity.isbn13,
    editionKey,
  });
  return { outcome: 'linked', bookId, created };
}

/**
 * What the look-before-create answered (#643 review): the book was born
 * here, the library already tracks it, or the author or the titles under it
 * tie and the caller's rules go on.
 */
type AuthorAndBook =
  | { kind: 'created'; book: BookRow }
  | { kind: 'tracked'; bookId: string }
  | { kind: 'ambiguous' };

/**
 * The author-and-book rows a creation needs (#643): the author by provider
 * key first, then by name — found or created, and given its provider key
 * when it lacked one (set-when-null, #357's rule) — and the book under it,
 * titled by the provider (a created row's name is the provider's, as
 * everywhere), with its work key backfilled the same way.
 *
 * Look before creating (#643 review): when the author is tracked, the
 * title is searched under it first — a tracked "Dune" born without a work
 * key and a file whose ISBN resolves here are one book, not two, and the
 * work key rides on the row that was already there. A lone match is
 * linked; a tie stays a tie and the caller's name rules go on, never a
 * coin flip.
 */
async function createAuthorAndBook(
  store: BookIdentifyStore,
  authorName: string,
  authorKey: string | null,
  title: string,
  year: number | null,
  workKey: string | null,
): Promise<AuthorAndBook> {
  // The key first (#643 review): it is the provider's own identity, and it
  // survives a name the library spells differently.
  let author: { id: string } | null = null;
  if (authorKey !== null) {
    const byKey = await store.findAuthorByKey(authorKey);
    if (byKey !== null) {
      author = { id: byKey.id };
    }
  }
  if (author === null) {
    const byName = await store.findAuthorByName(authorName);
    if (byName === 'tied') {
      // The library tracks this author more than once: one more row would
      // only add to that. A person chooses.
      return { kind: 'ambiguous' };
    }
    author = byName;
  }
  if (author === null) {
    author = await store.createAuthor({ name: authorName });
  }
  if (authorKey !== null) {
    await store.backfillAuthorKey(author.id, authorKey);
  }
  const titleMatches = await store.findBooksByTitle(author.id, title);
  const resolved = resolveByTitle(titleMatches, null);
  if (resolved !== null) {
    if (workKey !== null) {
      await store.backfillBookWorkKey(resolved, workKey);
    }
    return { kind: 'tracked', bookId: resolved };
  }
  if (titleMatches.length > 1) {
    return { kind: 'ambiguous' };
  }
  const book = await store.createBook({ authorId: author.id, title, year });
  if (workKey !== null) {
    await store.backfillBookWorkKey(book.id, workKey);
  }
  return { kind: 'created', book };
}

/**
 * Settles an edition the provider answered with (#643): adopt by work key,
 * then by edition key, then create — author, book, edition — with the
 * provider's title and year, the file's ISBNs and the record's keys. Null
 * when the record cannot create: no author name anywhere to name a row by
 * (author_id is not-null), and the name rules go on with the file's claims.
 */
async function settleByRecord(
  deps: BookIdentifyDeps,
  evidence: BookFileEvidence,
  identity: BookIdentity,
  record: BookEditionMetadata,
): Promise<BookIdentifyOutcome | null> {
  const { store, provider } = deps;
  if (record.workKey !== null) {
    const byWork = await store.findBookByWorkKey(record.workKey);
    if (byWork !== null) {
      return settleLink(deps, evidence, identity, byWork.id, record.editionKey, false);
    }
  }
  const byEdition = await store.findEditionByEditionKey(record.editionKey);
  if (byEdition !== null) {
    return settleLink(deps, evidence, identity, byEdition.bookId, record.editionKey, false);
  }
  // Create: the author name is the file's claim; without one, the record's
  // author key resolves a name — a record with neither cannot create a row.
  let authorName = identity.authors[0] ?? null;
  const authorKey = record.authors[0]?.authorKey ?? null;
  if (authorName === null && authorKey !== null) {
    const author = await providerCall(() => provider.getAuthor(authorKey));
    if ('waiting' in author) {
      return { outcome: 'waiting', reason: author.waiting };
    }
    authorName = author.value?.name ?? null;
  }
  if (authorName === null) {
    return null;
  }
  // The created book's year is the work's, never the edition's (#643
  // review): a 2012 reprint of The Hobbit does not make the book new. The
  // work's first-publish year is asked of the provider; a record without a
  // work key has none to ask for, and the year stays null rather than
  // landing on the edition's or the file's claim.
  const workKey = record.workKey;
  let year: number | null = null;
  if (workKey !== null) {
    const work = await providerCall(() => provider.getWork(workKey));
    if ('waiting' in work) {
      return { outcome: 'waiting', reason: work.waiting };
    }
    year = work.value?.firstPublishYear ?? null;
  }
  const settled = await createAuthorAndBook(
    store,
    authorName,
    authorKey,
    record.title,
    year,
    workKey,
  );
  if (settled.kind === 'tracked') {
    // The library already tracks this author and title (#643 review): the
    // file is that book's, and the work key now rides on the row.
    return settleLink(deps, evidence, identity, settled.bookId, record.editionKey, false);
  }
  if (settled.kind === 'ambiguous') {
    // Same-title rows the rules cannot separate: the name rules go on and
    // report the ambiguity (#640's rule — a person chooses).
    return null;
  }
  return settleLink(deps, evidence, identity, settled.book.id, record.editionKey, true);
}

/** Gives a file to the book that a person chose for it (#645). */
export function linkChosenBookFile(
  deps: Pick<BookIdentifyDeps, 'store' | 'now'>,
  evidence: BookFileEvidence,
  bookId: string,
): Promise<BookIdentifyOutcome> {
  return settleLink(deps, evidence, readIdentity(evidence), bookId, null, false);
}

export async function identifyBookFile(
  deps: BookIdentifyDeps,
  evidence: BookFileEvidence,
): Promise<BookIdentifyOutcome> {
  const outcome = await identifyWith(deps, evidence, readIdentity(evidence));
  // The path retry (#643 review): a PDF's own details are the authoring
  // tool's, not the publisher's — "dune_final" by "Administrator" beside
  // Dune.epub in "Frank Herbert/Dune (1965)/" names nothing, while the
  // path names the book. When a PDF's details led to no match and no
  // sidecar spoke, the path gets its turn before the file is given up on:
  // two formats in one folder become one book.
  if (
    outcome.outcome === 'unidentified' &&
    outcome.reason === 'no_clear_match' &&
    evidence.sidecar === null &&
    evidence.file?.source === 'pdf'
  ) {
    const pathOnly: BookFileEvidence = { ...evidence, sidecar: null, file: null };
    const retry = await identifyWith(deps, pathOnly, readIdentity(pathOnly));
    // The path's answer — a link, or guesses from the file's own folder
    // and name — replaces the container's dead end (#645's candidates).
    // A retry that waits on the provider waits too (#707 second review,
    // point 3): recording the first pass's no_clear_match would settle the
    // file for good — later runs never look at it again — while the path's
    // turn was only cut short by an outage. The file keeps waiting, and
    // the next run gives the path its turn.
    return retry;
  }
  return outcome;
}

async function identifyWith(
  deps: BookIdentifyDeps,
  evidence: BookFileEvidence,
  identity: BookIdentity,
): Promise<BookIdentifyOutcome> {
  const { store, provider } = deps;

  // 1. Already an edition's file: the link stands (#643). The match is the
  //    file's own row or its ABSOLUTE path (#687 review's rule): a row
  //    without a file link gets it here, and its book stays, because what the
  //    library says outranks a guess.
  const existing = await store.editionsOfFile({
    libraryFileId: evidence.fileId,
    absolutePath: evidence.absolutePath,
  });
  const linked = existing.find((row) => row.libraryFileId === evidence.fileId);
  if (linked !== undefined) {
    return { outcome: 'linked', bookId: linked.bookId, created: false };
  }
  const byPath = existing.find(
    (row) => row.libraryFileId === null && row.filePath === evidence.absolutePath,
  );
  if (byPath !== undefined) {
    const adopted = await store.adoptEditionFile({
      editionId: byPath.id,
      libraryFileId: evidence.fileId,
      isbn10: identity.isbn10,
      isbn13: identity.isbn13,
      // No edition key rides from a file's own facts: the row's key, when
      // it has one, is the provider's and stays.
      editionKey: null,
    });
    if (!adopted) {
      // The row gained a link meanwhile — someone else's answer. The file
      // keeps its state, and the next run identifies it again (#521's
      // posture: never fight a link that came in under the run).
      throw new Error('The edition was linked to another file meanwhile');
    }
    return { outcome: 'linked', bookId: byPath.bookId, created: false };
  }

  // 2. A damaged file is recorded with its reason (#643): the container
  //    could not be read, and a sidecar that parsed still speaks for it —
  //    one without, there is nothing to go on but the reason.
  if (evidence.fileStatus === 'unreadable' && evidence.sidecar === null) {
    return { outcome: 'unidentified', reason: 'unreadable_file', candidates: [] };
  }

  // 3. An ISBN is identity (#643, the engine's rule #175): exactly one
  //    tracked book carrying it wins; a tie or a miss falls through — the
  //    provider next, then the name rules.
  if (identity.isbn13 !== null || identity.isbn10 !== null) {
    const refs = await store.findBookRefsByIsbn(identity.isbn13, identity.isbn10);
    if (refs.length === 1) {
      const ref = refs[0];
      if (ref !== undefined) {
        return settleLink(deps, evidence, identity, ref.bookId, null, false);
      }
    }
    const edition = await providerCall(() =>
      provider.getEditionByIsbn(identity.isbn13 ?? identity.isbn10 ?? ''),
    );
    if ('waiting' in edition) {
      return { outcome: 'waiting', reason: edition.waiting };
    }
    if (edition.value !== null) {
      const settled = await settleByRecord(deps, evidence, identity, edition.value);
      // Null: the record carried no author name to create by — the name
      // rules go on with the file's claims.
      if (settled !== null) {
        return settled;
      }
    }
  }

  // A title that parses to nothing cannot be searched or created by; with
  // no ISBN either, there is nothing to go on but the reason (#640's rule).
  const title = identity.title;
  if (title === null) {
    return { outcome: 'unidentified', reason: 'no_clear_match', candidates: [] };
  }

  // 4. The author and title against the books the library tracks: the
  //    engine's rules verbatim (#175), each claimed author tried in order.
  //    A surviving tie stays ambiguous, never a coin flip — and beside such
  //    rows identification never creates (#640's rule): a person chooses.
  let ambiguousTracked = false;
  const trackedRows: BookRow[] = [];
  for (const authorName of identity.authors) {
    const author = await store.findAuthorByName(authorName);
    if (author === null || author === 'tied') {
      continue;
    }
    const titleMatches = await store.findBooksByTitle(author.id, title);
    const resolved = resolveByTitle(titleMatches, identity.year);
    if (resolved !== null) {
      return settleLink(deps, evidence, identity, resolved, null, false);
    }
    for (const row of titleMatches) {
      if (!trackedRows.some((kept) => kept.id === row.id)) {
        trackedRows.push(row);
      }
    }
    ambiguousTracked = ambiguousTracked || titleMatches.length > 1;
  }

  // 5. The OpenLibrary search (#643): title and author qualifiers, under
  //    the shared clear-match rule (#640). A search with no author claim
  //    beside it is not run — a bare title answers with every book that
  //    shares one, and the rule's author side has nothing to hold on.
  const authorName = identity.authors[0] ?? null;
  const searchedHits: BookMetadataSearchHit[] = [];
  if (authorName !== null) {
    // The search asks for the author turned around (#713 review, point 2):
    // "Herbert, Frank" is sent as "Frank Herbert" — a quoted phrase the
    // index reads in the other order may find nothing, and the turned
    // name does not depend on that.
    const search = await providerCall(() =>
      provider.searchBooks(searchQuery(title, turnPlacedName(authorName))),
    );
    if ('waiting' in search) {
      return { outcome: 'waiting', reason: search.waiting };
    }
    const hits = search.value ?? [];
    searchedHits.push(...hits);
    const foldedTitle = foldTitle(title);
    const foldedAuthor = foldAuthorName(authorName);
    const scaled = scaleHits(hits, foldedTitle, foldedAuthor);
    // The edition's year must not rule out the only match by title and
    // author (#643 review): the clear-match rule's year tiebreak exists to
    // separate several candidates — one candidate that already carries the
    // claimed title and author is clear on its own, whatever year the
    // file's sidecar or package document claims.
    const lone = scaled.length === 1 ? scaled[0] : undefined;
    const byYear =
      lone !== undefined
        ? ({ status: 'clear', match: lone } as const)
        : clearTitleYearMatch({ title: foldedTitle, year: identity.year }, scaled);
    const most = byYear.status === 'ambiguous' ? mostEditionsOfYear(scaled, identity.year) : null;
    const clear = most === null ? byYear : ({ status: 'clear', match: most } as const);
    if (clear.status === 'clear') {
      const hit = clear.match.hit;
      if (hit.workKey !== null) {
        const byWork = await store.findBookByWorkKey(hit.workKey);
        if (byWork !== null) {
          return settleLink(deps, evidence, identity, byWork.id, hit.editionKey, false);
        }
      }
      if (hit.editionKey !== null) {
        const byEdition = await store.findEditionByEditionKey(hit.editionKey);
        if (byEdition !== null) {
          return settleLink(deps, evidence, identity, byEdition.bookId, hit.editionKey, false);
        }
      }
      if (ambiguousTracked) {
        // Same-title rows exist that nothing picks between: the hit does
        // not settle them, and a new row beside them would (#640's rule).
        // The candidates carry both sides.
        return {
          outcome: 'unidentified',
          reason: 'no_clear_match',
          candidates: [
            ...trackedCandidates(trackedRows),
            ...hitCandidates(searchedHits),
          ].slice(0, MAX_CANDIDATES),
        };
      }
      // The author the row is born under is the search result's own name
      // (#713 review, point 2): the file may claim "Herbert, Frank", and a
      // row saved as such is a name no lookup of its own finds.
      const hitAuthor =
        hit.authorNames.find((name) => foldAuthorName(name) === foldedAuthor) ?? authorName;
      const settled = await createAuthorAndBook(
        store,
        hitAuthor,
        null,
        hit.title,
        // The work's year, never the file's claim (#643 review) — a hit
        // that carries none leaves the year null rather than landing on
        // the edition's year.
        hit.firstPublishYear,
        hit.workKey,
      );
      if (settled.kind === 'tracked') {
        return settleLink(deps, evidence, identity, settled.bookId, hit.editionKey, false);
      }
      if (settled.kind === 'ambiguous') {
        // Same-title rows the rules cannot separate — the same answer the
        // ambiguousTracked branch above gives (#640's rule).
        return {
          outcome: 'unidentified',
          reason: 'no_clear_match',
          candidates: [
            ...trackedCandidates(trackedRows),
            ...hitCandidates(searchedHits),
          ].slice(0, MAX_CANDIDATES),
        };
      }
      return settleLink(deps, evidence, identity, settled.book.id, hit.editionKey, true);
    }
  }

  // No clear match: the best guesses go to #645 — tracked rows first (they
  // can be used as they are), then the search's top hits. Beside same-title
  // rows identification cannot separate, the engine's ambiguous title: a
  // person chooses, identification does not create.
  const candidates = [
    ...trackedCandidates(trackedRows),
    ...hitCandidates(searchedHits),
  ].slice(0, MAX_CANDIDATES);
  return { outcome: 'unidentified', reason: 'no_clear_match', candidates };
}