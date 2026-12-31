import type { ChosenTitleOf } from '@mediarr/shared';
import { parseBookFormat, parseBookPath, parseBookQuality } from './filename.js';
import type { BookAuthorRow, BookRefByIsbn, BookRow, BooksImportStore } from './store.js';

/**
 * Books library import engine (issue #175): turns synced media-server
 * book items (walker details, issue #86) into book_authors / book_books /
 * book_editions rows. The hierarchy mirrors the music engine's
 * artist→album→track attribution (#160) with the books equivalents:
 * author→book→edition.
 *
 * Attribution order per item:
 *   1. provider ISBN — Jellyfin's books plugin reports the edition ISBN
 *      under details.providerIds.ISBN (live-verified against the test
 *      stack: 8 of 16 synced book items carry it). An ISBN resolving to
 *      exactly one tracked book wins; dirty data (reprints repeat ISBNs)
 *      or a miss falls through to the name path — matching is never a
 *      coin flip. Amazon ASINs and Google Books volume ids ride other
 *      provider keys: different identifier systems, never conflated with
 *      an ISBN;
 *   2. filename/directory parsing (#175): "<author> - <title>" names and
 *      "<author>/<book dir> (<year>)/" layouts recover what the walker
 *      doesn't report for book items — the author, above all (the walker
 *      reports the book title, never an author name);
 *   3. exact (author, title) matching — the server title always wins; a
 *      surviving tie breaks on the known year (server first, path
 *      backfill), and a tie that survives that is reported as
 *      `ambiguous_title`, never guessed;
 *   4. create — as a last resort, with the server year or the parsed
 *      book-directory year (backfilled, counted separately).
 *
 * Series metadata (the walker's seriesTitle/episodeNumber) is deliberately
 * not tracked in v1 — the schema has no series slot (#44) — and neither is
 * communityRating. Items that can't be attributed are reported with a
 * static reason code, never silently dropped.
 *
 * Scope decision (documented on #175): no file I/O. The server container
 * mounts no media library (deployment topology — compose.yml gives the
 * media volume to the media server, not to Mediarr), so EPUB OPF / PDF
 * info-dictionary reading would be unreachable in the shipped deployment;
 * meanwhile Jellyfin already surfaces the edition-level metadata that
 * matters — the ISBN rides providerIds. This mirrors the music engine's
 * audio-tag deferral (#160: "true audio-tag (ID3/vorbis) reading is not
 * part of this slice") and follows the TV (#87), movies (#144) and music
 * (#160) filename-only precedent.
 *
 * Quality (#45): editions grade from the file extension at import — the
 * format token records what the file IS (free text), the graded quality
 * maps it onto the shared catalog vocabulary. An unparseable extension
 * stays null on both: never guessed.
 */

export type BooksUnparsedReason = 'no_file' | 'no_author' | 'ambiguous_title';

export interface BooksImportSummary {
  itemsScanned: number;
  authorsCreated: number;
  authorsMatched: number;
  booksCreated: number;
  booksMatched: number;
  /** Editions written (upserted — re-imports refresh, never duplicate). */
  editionsWritten: number;
  /** Written editions whose file extension graded a quality (issue #45). */
  editionsGraded: number;
  /** Created book rows whose year came from the path (server had none). */
  booksYearFromPath: number;
  /** Books the reconciliation emptied and pruned (#293). */
  booksPruned: number;
  /** Unlinked edition shells removed because a linked edition replaced them (#293). */
  editionShellsRemoved: number;
  /** Static reason codes only — item ids, never paths or filenames. */
  unparsed: Array<{ itemId: string; reason: BooksUnparsedReason }>;
  /** Fraction of scanned items successfully attributed; null when nothing scanned. */
  parseSuccessRate: number | null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

const ISBN_13_PATTERN = /^\d{13}$/;
// An ISBN-10 check digit may be 'X'; normalization uppercases it.
const ISBN_10_PATTERN = /^\d{9}[\dX]$/;
// The label an identifier carries (#643 review): the EPUB's `urn:isbn:`,
// and the `isbn:` / `ISBN ` labels tools and publishers write. Stripped
// from the compacted value, before the shapes are tested.
const ISBN_LABEL = /^(?:urn:isbn:|isbn:|isbn)/i;

export interface NormalizedIsbn {
  isbn10: string | null;
  isbn13: string | null;
}

const NO_ISBN: NormalizedIsbn = { isbn10: null, isbn13: null };

/**
 * Server-reported ISBN → the tracked isbn10/isbn13 columns. Hyphen and
 * whitespace grouping separators are stripped, and an identifier label
 * (`urn:isbn:`, `isbn:`, `ISBN `) comes off first — pandoc and the EPUB
 * identifiers both write the label with the digits (#643 review). A
 * 13-digit value lands in isbn13, a 10-character value in isbn10 — but
 * only when it verifies (#643 review): an ISBN-13 must start 978 or 979
 * and carry the mod-10 check digit, an ISBN-10 the mod-11 one, and an
 * all-zero run is refused outright. A made-up ISBN links files to the
 * wrong book, so a value that fails the check is never stored — like
 * short, long or otherwise non-ISBN noise it yields both null, and the
 * store's fill-never-wipe semantics keep whatever was tracked.
 *
 * Exported (#643): the OPF reader normalizes package ISBNs with the same
 * rule, so a file's ISBN and a server item's land in the same columns.
 */
export function normalizeIsbn(raw: string): NormalizedIsbn {
  const compact = raw.replaceAll(/[-\s]/g, '').toUpperCase().replace(ISBN_LABEL, '');
  if (ISBN_13_PATTERN.test(compact)) {
    return isIsbn13(compact) ? { isbn10: null, isbn13: compact } : NO_ISBN;
  }
  if (ISBN_10_PATTERN.test(compact)) {
    return isIsbn10(compact) ? { isbn10: compact, isbn13: null } : NO_ISBN;
  }
  return NO_ISBN;
}

/**
 * Whether a 13-digit value is a real ISBN-13 (#643 review): the 978/979
 * bookland prefix and the mod-10 check digit — weights 1 and 3 over the
 * first twelve, the check making the whole sum a multiple of ten. The
 * prefix rule alone refuses the all-zero run ("0000000000000"), which
 * the arithmetic would happily pass.
 */
function isIsbn13(value: string): boolean {
  if (!value.startsWith('978') && !value.startsWith('979')) {
    return false;
  }
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    // eslint-disable-next-line security/detect-object-injection -- walk position over the fixed-width ISBN digits, never input
    sum += Number(value[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return (10 - (sum % 10)) % 10 === Number(value[12]);
}

/**
 * Whether a 10-character value is a real ISBN-10 (#643 review): the mod-11
 * check digit — weights 10 down to 2 over the first nine, 'X' standing
 * for ten — and not the all-zero run, which the arithmetic passes but no
 * book carries.
 */
function isIsbn10(value: string): boolean {
  if (value === '0000000000') {
    return false;
  }
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    // eslint-disable-next-line security/detect-object-injection -- walk position over the fixed-width ISBN digits, never input
    sum += Number(value[i]) * (10 - i);
  }
  const check = value[9] === 'X' ? 10 : Number(value[9]);
  return (sum + check) % 11 === 0;
}

/**
 * The edition ISBN from the walker's provider ids. Jellyfin's books plugin
 * reports it under the fixed `ISBN` key (live-verified 2026-12-16 against
 * the test stack); the Amazon (B0…) and GoogleBooks keys ride alongside on
 * some items and are deliberately NOT read — different identifier systems,
 * conflating them would be guessing.
 */
function providerIsbn(details: Record<string, unknown>): NormalizedIsbn {
  const providerIds = details.providerIds;
  if (typeof providerIds !== 'object' || providerIds === null) {
    return NO_ISBN;
  }
  // The fixed `ISBN` key above — a literal index, never user input.
  const value = (providerIds as Record<string, unknown>)['ISBN'];
  const text = asString(value);
  return text === null ? NO_ISBN : normalizeIsbn(text);
}

export async function runBooksImport(
  store: BooksImportStore,
  { chosenTitleOf = () => null }: { chosenTitleOf?: ChosenTitleOf } = {},
): Promise<BooksImportSummary> {
  const items = await store.listBookItems();

  let authorsCreated = 0;
  let authorsMatched = 0;
  let booksCreated = 0;
  let booksMatched = 0;
  let editionsWritten = 0;
  let editionsGraded = 0;
  let booksYearFromPath = 0;
  let attributed = 0;
  const unparsed: BooksImportSummary['unparsed'] = [];

  // Lookahead caches keep re-imports of the same author/book to one query;
  // they are updated after a create so later items with the same identity
  // in one run match instead of duplicating. The ISBN cache follows the
  // same rule in reverse: once an item has attributed a book under an
  // ISBN, a second item carrying the same ISBN in the same run sees it —
  // but a TIE stays a tie for the whole run (dirty data is never resolved
  // by a coin flip on one item's behalf).
  const authorByName = new Map<string, BookAuthorRow | null>();
  const booksByTitle = new Map<string, BookRow[]>();
  const booksByIsbn = new Map<string, BookRefByIsbn[]>();
  // #293: books an edition was re-linked away from during this run — the
  // reconciliation prunes the ones no edition carries anymore. Each comes with
  // the book its first edition went to, which takes over the users' progress.
  const relinkedFromBooks = new Map<string, string>();

  for (const item of items) {
    const details = item.details ?? {};

    const filePath = asString(details.filePath);
    if (filePath === null) {
      unparsed.push({ itemId: item.id, reason: 'no_file' });
      continue;
    }
    const parsed = parseBookPath(filePath);
    // The book that a person chose for the file (#645) wins over all the server
    // says, also over its ISBN: that is the one of the book it takes it for.
    const chosen = chosenTitleOf(filePath);
    const isbn = chosen === null ? providerIsbn(details) : NO_ISBN;

    // Book: provider ISBN first — exactly one tracked book carrying it
    // wins; a tie or a miss falls through to the name path.
    let book: { bookId: string; authorId?: string } | null = null;
    if (chosen !== null) {
      book = { bookId: chosen.titleId };
      booksMatched += 1;
    }
    const isbnKey =
      isbn.isbn13 !== null || isbn.isbn10 !== null
        ? `${isbn.isbn13 ?? ''}|${isbn.isbn10 ?? ''}`
        : null;
    if (isbnKey !== null) {
      if (!booksByIsbn.has(isbnKey)) {
        booksByIsbn.set(isbnKey, await store.findBookRefsByIsbn(isbn.isbn13, isbn.isbn10));
      }
      const refs = booksByIsbn.get(isbnKey) ?? [];
      const ref = refs.length === 1 ? (refs[0] ?? null) : null;
      if (ref !== null) {
        book = { bookId: ref.bookId, authorId: ref.authorId };
        booksMatched += 1;
      }
    }

    if (book === null) {
      // Author: recovered from the filename/directory layout — the walker
      // reports no author name for book items. A name that can't be
      // recovered can't create a row (name is not-null), so the item
      // reports `no_author` instead of guessing.
      const authorName = parsed.author;
      if (authorName === null) {
        unparsed.push({ itemId: item.id, reason: 'no_author' });
        continue;
      }
      let author: BookAuthorRow | null;
      if (!authorByName.has(authorName)) {
        authorByName.set(authorName, await store.findAuthorByName(authorName));
      }
      author = authorByName.get(authorName) ?? null;
      if (author === null) {
        author = await store.createAuthor({ name: authorName });
        authorsCreated += 1;
        authorByName.set(authorName, author);
      } else {
        authorsMatched += 1;
      }

      // Book: exact (author, title) — the server title always wins; a
      // surviving tie breaks on the known year (server first, path
      // backfill), never a coin flip.
      const titleKey = `${author.id}:${item.title}`;
      if (!booksByTitle.has(titleKey)) {
        booksByTitle.set(titleKey, await store.findBooksByTitle(author.id, item.title));
      }
      const titleCandidates = booksByTitle.get(titleKey) ?? [];
      let matchedBook: BookRow | null = null;
      if (titleCandidates.length === 1) {
        matchedBook = titleCandidates[0] ?? null;
      } else if (titleCandidates.length > 1) {
        const year = item.year ?? parsed.bookYear;
        const withYear =
          year === null
            ? []
            : titleCandidates.filter((candidate) => candidate.year === year);
        if (withYear.length === 1) {
          matchedBook = withYear[0] ?? null;
        } else {
          unparsed.push({ itemId: item.id, reason: 'ambiguous_title' });
          continue;
        }
      }
      if (matchedBook === null) {
        const year = item.year ?? parsed.bookYear;
        const created = await store.createBook({
          authorId: author.id,
          title: item.title,
          year,
        });
        booksCreated += 1;
        if (item.year === null && parsed.bookYear !== null) {
          booksYearFromPath += 1;
        }
        booksByTitle.set(titleKey, [...titleCandidates, created]);
        matchedBook = created;
      } else {
        booksMatched += 1;
      }
      book = { bookId: matchedBook.id, authorId: author.id };
    }

    // Within one run, a second item sharing this ISBN must see the book
    // this item just attributed it to — only when the lookup came up
    // empty; a tie stays a tie (see the cache note above).
    const { bookId, authorId } = book;
    if (isbnKey !== null && authorId !== undefined) {
      const cached = booksByIsbn.get(isbnKey);
      if (cached !== undefined && cached.length === 0) {
        booksByIsbn.set(isbnKey, [{ bookId, authorId }]);
      }
    }

    // Format + quality (#45/#175): the extension records what the file IS
    // (free-text format token) and grades it onto the shared catalog
    // vocabulary; an unparseable extension stays null on both — never
    // guessed.
    // #293: read the item's existing edition BEFORE the upsert — a re-link
    // that moves it to a different book can leave the old book empty, and
    // only the pre-upsert state shows where it came from.
    const existingEdition = await store.findEditionByMediaItem(item.id);
    if (
      existingEdition !== null &&
      existingEdition.bookId !== bookId &&
      !relinkedFromBooks.has(existingEdition.bookId)
    ) {
      relinkedFromBooks.set(existingEdition.bookId, bookId);
    }

    const format = parseBookFormat(filePath);
    const quality = parseBookQuality(filePath);
    await store.upsertEdition({
      bookId,
      mediaItemId: item.id,
      addedAt: item.addedAt,
      filePath,
      format,
      quality,
      isbn10: isbn.isbn10,
      isbn13: isbn.isbn13,
    });
    editionsWritten += 1;
    if (quality !== null) {
      editionsGraded += 1;
    }
    attributed += 1;
  }

  // #293 reconciliation, after every upsert of the run: shells a linked
  // edition replaced go first, so the prune gate doesn't count them; then
  // the books that a re-link or a removed shell just emptied. A book that
  // gained an edition later in the run counts above zero and survives, and
  // tracked-but-fileless books are never candidates (those are the wanted
  // sweep's input).
  const shells = await store.deleteSupersededEditionShells();
  const editionShellsRemoved = shells.length;
  const emptied = new Map([
    ...shells.map((shell) => [shell.bookId, shell.replacedInBookId] as const),
    ...relinkedFromBooks,
  ]);
  let booksPruned = 0;
  for (const [bookId, movedToBookId] of emptied) {
    if ((await store.countEditionsForBook(bookId)) === 0) {
      if (await store.deleteBook(bookId, movedToBookId)) {
        booksPruned += 1;
      }
    }
  }

  return {
    itemsScanned: items.length,
    authorsCreated,
    authorsMatched,
    booksCreated,
    booksMatched,
    editionsWritten,
    editionsGraded,
    booksYearFromPath,
    booksPruned,
    editionShellsRemoved,
    unparsed,
    parseSuccessRate:
      items.length === 0 ? null : Math.round((attributed / items.length) * 1000) / 1000,
  };
}