import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { foldTitle } from '@mediarr/shared';
import { createBooksAddStore } from '../add-store.js';
import {
  createBooksImportStore,
  editionKeyIsFree,
  type BookAuthorRow,
  type BookEditionFileLinkWrite,
  type BookRefByIsbn,
  type BookRow,
} from './store.js';

/**
 * The persistence surface books identification needs (M25, issue #643) on
 * top of the import engine's (#175): the edition rows that have this file
 * — including the ones the media server's sync wrote by path — and the
 * provider-key lookups the add flows own (#219). Composed from the two
 * existing stores, so every rule stays testable without a live Postgres,
 * the way MovieIdentifyStore and TvIdentifyStore are.
 */

/** An edition row that has this file, by link or by path (#643 step 1). */
export interface BookEditionFileRow {
  id: string;
  bookId: string;
  libraryFileId: string | null;
  /** The row's file path — absolute, the convention every writer uses. */
  filePath: string | null;
}

export interface BookIdentifyStore {
  /**
   * The editions that have this file (#643 step 1): one that points at the
   * library_files row, or one with no link that carries the file's ABSOLUTE
   * path — a row the media server's sync wrote (the sync never links files,
   * and a relative path only identifies a file together with its root
   * folder — the movies rule, #687 review). A file-linked row comes first;
   * a path match after it, ordered so the pick is deterministic.
   */
  editionsOfFile(query: {
    libraryFileId: string;
    absolutePath: string;
  }): Promise<BookEditionFileRow[]>;
  /**
   * Puts a file link on an unlinked edition row (#643 step 1): the row's
   * book and media-item link stay — the sync's attribution outranks a
   * guess, and identification only records which file is the edition's.
   * The file's ISBNs fill what the row lacks (set-when-null), and the
   * edition key rides only when no other row holds it (#596). The row must
   * still be unlinked: a link that came in meanwhile is someone else's
   * answer. Resolves false when it did.
   */
  adoptEditionFile(write: {
    editionId: string;
    libraryFileId: string;
    isbn10: string | null;
    isbn13: string | null;
    editionKey: string | null;
  }): Promise<boolean>;
  /**
   * The author with this exact name, or else the only one that reads like
   * it in a path (#175), or else the one its fold names (#643 review: dot,
   * spacing and "Last, First" differences are one author). `tied` when
   * several do: the library tracks the author, and nothing says which row
   * it is, so a caller must not create one more.
   */
  findAuthorByName(name: string): Promise<BookAuthorRow | 'tied' | null>;
  createAuthor(row: { name: string }): Promise<BookAuthorRow>;
  /** All title matches under one author, exact ones or else those that read like this in a path (#175). */
  findBooksByTitle(authorId: string, title: string): Promise<BookRow[]>;
  createBook(row: { authorId: string; title: string; year: number | null }): Promise<BookRow>;
  /** Distinct books tracked under an ISBN (either column), with their author (#175). */
  findBookRefsByIsbn(isbn13: string | null, isbn10: string | null): Promise<BookRefByIsbn[]>;
  /** The tracked author holding a provider key (#219), if any. */
  findAuthorByKey(authorKey: string): Promise<{ id: string } | null>;
  /** The tracked book holding a provider key (#219), if any. */
  findBookByWorkKey(workKey: string): Promise<{ id: string } | null>;
  /** The edition holding an OpenLibrary key (#643): keys are unique. */
  findEditionByEditionKey(editionKey: string): Promise<{ id: string; bookId: string } | null>;
  /** Gives an author its provider key, only when it has none (#219). */
  backfillAuthorKey(authorId: string, authorKey: string): Promise<boolean>;
  /** Gives a book its work key, only when it has none (#219). */
  backfillBookWorkKey(bookId: string, workKey: string): Promise<boolean>;
  /** Inserts or refreshes the edition row a file owns (#639, extended by #643). */
  linkEditionFile(write: BookEditionFileLinkWrite): Promise<boolean>;
}

/** What follows a comma without being a first name: "Martin Luther King, Jr." */
const GENERATION_SUFFIX = /^(?:jr|sr|ii|iii|iv)\.?$/i;
/** The same, but "Smith, M.D." may be initials: only behind a full name. */
const FULL_NAME_SUFFIX = /^(?:junior|senior|esq|m\.?\s?d|ph\.?\s?d)\.?$/i;

function isNameSuffix(text: string, nameBefore: string): boolean {
  return (
    GENERATION_SUFFIX.test(text) || (/\s/.test(nameBefore) && FULL_NAME_SUFFIX.test(text))
  );
}

/**
 * A "Last, First" spelling turned around, the rest of the name untouched
 * (#713 review, point 2): the search asks OpenLibrary for "Frank Herbert"
 * rather than "Herbert, Frank" — a quoted phrase the index reads in the
 * other order may find nothing, and the turned-around name does not
 * depend on that. A comma with nothing on one side is no placement, and
 * neither is one before a suffix ("Martin Luther King, Jr."): the name
 * stays as written. "King, Martin Luther, Jr." keeps its suffix last.
 */
export function turnPlacedName(name: string): string {
  const trimmed = name.trim();
  const comma = trimmed.indexOf(',');
  if (comma === -1) {
    return trimmed;
  }
  const last = trimmed.slice(0, comma).trim();
  const first = trimmed.slice(comma + 1).trim();
  if (last === '' || first === '' || isNameSuffix(first, last)) {
    return trimmed;
  }
  const suffixComma = first.lastIndexOf(',');
  if (suffixComma !== -1) {
    const given = first.slice(0, suffixComma).trim();
    const suffix = first.slice(suffixComma + 1).trim();
    if (given !== '' && isNameSuffix(suffix, `${given} ${last}`)) {
      return `${given} ${last} ${suffix}`;
    }
  }
  return `${first} ${last}`;
}

/**
 * An author name folded to its identity (#643 review, extended by #713
 * review, point 1): a "Last, First" spelling turned around and then folded
 * with the title fold — "J.R.R. Tolkien", "J. R. R. Tolkien" and
 * "Tolkien, J.R.R." all fold to "j r r tolkien", and the accents,
 * apostrophes and hyphens the title fold evened out go the same way here:
 * "Gabriel García Márquez" is "Gabriel Garcia Marquez", "Tim O'Brien" is
 * "Tim O'Brien", and "Jean-Paul Sartre" is "Jean Paul Sartre". Exported
 * for the tests: the fold is the rule, and the rule is tested on its own.
 */
export function foldAuthorName(name: string): string {
  return foldTitle(turnPlacedName(name));
}

/** The name with only case, dots, spacing and placement evened out: accents still count. */
function spellAuthorName(name: string): string {
  return turnPlacedName(name).replaceAll('.', ' ').replaceAll(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The one author a name folds to. Several rows can share a fold — a library
 * may hold "Gabriel Garcia Marquez" beside "Gabriel García Márquez" — and
 * then the one that is also spelled like the name wins; without one it is
 * `tied`. A name that folds to nothing ("????", what a bad conversion
 * leaves) names nobody: every such name would be the same author.
 */
export function matchAuthorByFold<T extends { name: string }>(
  rows: readonly T[],
  name: string,
): T | 'tied' | null {
  const folded = foldAuthorName(name);
  if (folded === '') {
    return null;
  }
  const matches = rows.filter((row) => foldAuthorName(row.name) === folded);
  if (matches.length <= 1) {
    return matches[0] ?? null;
  }
  const spelling = spellAuthorName(name);
  const spelled = matches.filter((row) => spellAuthorName(row.name) === spelling);
  return spelled.length === 1 ? (spelled[0] ?? null) : 'tied';
}

export function createBookIdentifyStore(db: MediarrDb): BookIdentifyStore {
  const importStore = createBooksImportStore(db);
  const addStore = createBooksAddStore(db);
  return {
    async editionsOfFile({ libraryFileId, absolutePath }) {
      const rows = await db
        .select({
          id: schema.bookEditions.id,
          bookId: schema.bookEditions.bookId,
          libraryFileId: schema.bookEditions.libraryFileId,
          filePath: schema.bookEditions.filePath,
        })
        .from(schema.bookEditions)
        .where(
          or(
            eq(schema.bookEditions.libraryFileId, libraryFileId),
            and(
              isNull(schema.bookEditions.libraryFileId),
              eq(schema.bookEditions.filePath, absolutePath),
            ),
          ),
        )
        // A file-linked row first — it is the file's own answer — then the
        // path matches, ordered so the pick is deterministic.
        .orderBy(sql`${schema.bookEditions.libraryFileId} is null`, asc(schema.bookEditions.id))
        .limit(2);
      return rows;
    },

    async adoptEditionFile(write) {
      // #643 step 1: the sync's row takes the file link. The book, the
      // media-item link and the add date stay — the sync's attribution
      // outranks a guess; the file's ISBNs fill what the row lacks
      // (set-when-null), and the edition key rides only when no other row
      // holds it (#596). The WHERE is the guard: a row that gained a link
      // meanwhile is someone else's answer, and this is a no-op.
      const keyFree = await editionKeyIsFree(db, write.editionKey, write.editionId);
      const updated = await db
        .update(schema.bookEditions)
        .set({
          libraryFileId: write.libraryFileId,
          isbn10: sql`coalesce(${schema.bookEditions.isbn10}, ${write.isbn10})`,
          isbn13: sql`coalesce(${schema.bookEditions.isbn13}, ${write.isbn13})`,
          ...(keyFree
            ? {
                editionKey: sql`coalesce(${schema.bookEditions.editionKey}, ${write.editionKey})`,
              }
            : {}),
        })
        .where(
          and(
            eq(schema.bookEditions.id, write.editionId),
            isNull(schema.bookEditions.libraryFileId),
          ),
        )
        .returning({ id: schema.bookEditions.id });
      return updated.length > 0;
    },

    async findAuthorByName(name) {
      const exact = await importStore.findAuthorByName(name);
      if (exact !== null) {
        return exact;
      }
      // The folded comparison (#643 review): "J.R.R. Tolkien", "J. R. R.
      // Tolkien" and "Tolkien, J.R.R." are one author — the exact name and
      // the placed-name layer both miss a spelling difference the fold
      // erases. A tie is never a coin flip.
      const rows = await db
        .select({ id: schema.bookAuthors.id, name: schema.bookAuthors.name })
        .from(schema.bookAuthors);
      return matchAuthorByFold(rows, name);
    },

    createAuthor(row) {
      return importStore.createAuthor(row);
    },

    findBooksByTitle(authorId, title) {
      return importStore.findBooksByTitle(authorId, title);
    },

    createBook(row) {
      return importStore.createBook(row);
    },

    findBookRefsByIsbn(isbn13, isbn10) {
      return importStore.findBookRefsByIsbn(isbn13, isbn10);
    },

    findAuthorByKey(authorKey) {
      return addStore.findAuthorByKey(authorKey);
    },

    findBookByWorkKey(workKey) {
      return addStore.findBookByWorkKey(workKey);
    },

    async findEditionByEditionKey(editionKey) {
      const [row] = await db
        .select({ id: schema.bookEditions.id, bookId: schema.bookEditions.bookId })
        .from(schema.bookEditions)
        .where(eq(schema.bookEditions.editionKey, editionKey))
        .limit(1);
      return row ?? null;
    },

    backfillAuthorKey(authorId, authorKey) {
      return addStore.backfillAuthorKey(authorId, authorKey);
    },

    backfillBookWorkKey(bookId, workKey) {
      return addStore.backfillBookWorkKey(bookId, workKey);
    },

    linkEditionFile(write) {
      return importStore.linkEditionFile(write);
    },
  };
}