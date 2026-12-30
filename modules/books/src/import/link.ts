import { parseBookFormat, parseBookQuality } from './filename.js';
import type { BookRow, BooksImportStore } from './store.js';

/**
 * Links a file an import placed to its edition row (#639) — the
 * import-time counterpart of the engine's book match: the same certainty
 * rules on the same inputs, minus the create. An author or book is never
 * born here; identification from a file's name and tags (#640-#643) is
 * what settles names the library does not track yet, and #645 is where
 * they surface.
 *
 * The book the GRAB recorded outranks the name parse, exactly like the
 * placement (#280): the id only rides when the scope lookup proved the row
 * exists. Without it, the engine's rules apply — a lone title match under
 * the author stands, several are broken by the known year, and a tie that
 * survives stays unmatched, never a coin flip. A release name without a
 * title matches nothing: the author alone is not identity.
 *
 * One file owns one edition row — the engine's rule (#293) — but keyed by
 * the file, since editions carry no unique tuple. The format and quality
 * grade from the RELEASE name's extension, the same matrix the engine
 * grades file paths with (#45).
 */

export interface ImportedBookFileLink {
  /** The library_files row of the placed file. */
  libraryFileId: string;
  /** The placed path inside the root folder. */
  filePath: string;
  /** The client-reported release path — attribution and grading source. */
  releasePath: string;
  /** The author attribution parsed from the release path (#280). */
  author: string;
  /** Null when the release name carries no title — nothing to match. */
  title: string | null;
  /** The book year the name or the grab scope carries; null when neither does. */
  bookYear: number | null;
  /** The book the grab recorded (#280), when the scope lookup proved it. */
  bookId: string | null;
}

/**
 * The engine's title rules (#175) without the create: a lone match stands,
 * several under one author break on the known year, and a tie that survives
 * it stays unmatched. Exported (#643): identification from a file's own
 * details runs the same rules on the same inputs.
 */
export function resolveByTitle(candidates: BookRow[], year: number | null): string | null {
  if (candidates.length === 1) {
    return candidates[0]?.id ?? null;
  }
  if (candidates.length > 1) {
    const withYear = year === null ? [] : candidates.filter((row) => row.year === year);
    if (withYear.length === 1) {
      return withYear[0]?.id ?? null;
    }
  }
  return null;
}

export async function linkImportedBookFile(
  store: BooksImportStore,
  link: ImportedBookFileLink,
): Promise<boolean> {
  let bookId = link.bookId;
  if (bookId === null) {
    if (link.title === null) {
      return false;
    }
    const author = await store.findAuthorByName(link.author);
    if (author === null) {
      return false;
    }
    const resolved = resolveByTitle(
      await store.findBooksByTitle(author.id, link.title),
      link.bookYear,
    );
    if (resolved === null) {
      return false;
    }
    bookId = resolved;
  }
  await store.linkEditionFile({
    bookId,
    libraryFileId: link.libraryFileId,
    filePath: link.filePath,
    format: parseBookFormat(link.releasePath),
    quality: parseBookQuality(link.releasePath),
    addedAt: new Date(),
  });
  return true;
}