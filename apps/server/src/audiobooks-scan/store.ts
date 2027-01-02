import { and, asc, eq, inArray, isNull, like } from 'drizzle-orm';
import { escapeLikePattern, schema, type MediarrDb } from '@mediarr/db';
import type { AudiobookFileRole } from '@mediarr/shared';
import {
  groupAudiobookFiles,
  sanitizeAudiobookDescription,
  type AudiobookChapterSet,
  type AudiobookGroup,
  type AudiobookGroupOptions,
  type AudiobookMetadata,
} from '@mediarr/module-audiobooks';
import type { Transaction } from '../management/remove.js';
import { findOrCreateAuthor, findOrCreateNarrator, findOrCreateSeries } from './credits.js';

/**
 * The audiobook scan's store (#404): what the grouping found, written into
 * the module's rows. The walk is the library scanner's (#637/#661) — this
 * reads the file rows it recorded and writes the books, in place:
 *
 *   - a book is matched to its group by the book that has no files and
 *     sits at the group's folder path first: a stray file that merged two
 *     folders leaves the folder's own book behind while the group's files
 *     point at the merged one, and the links consulted first would hand
 *     the group the merged book and leave the folder's own missing for
 *     good (#404 review); then by the files' links — the scanner keeps
 *     file rows across moves and renames (#661), so a moved folder's
 *     files still point at their book and the book keeps its id, with the
 *     edits and the listening progress hanging off it; then by the folder
 *     path, then by the files' inodes. One book is matched to only one
 *     group in a scan (#404 review): a book a group already took is out,
 *     and the group whose files pointed at it takes the book that was in
 *     its folder before, or a new one — two folders merged by a stray
 *     file separate again;
 *   - a loose file's book stores its file's path in `path`: every loose
 *     book once had the root folder as its path, and the match by path
 *     took the first loose book there (#404 review). The path also loads
 *     books that have no files — a root folder removed and added again
 *     leaves the books behind while the file rows cascade away (#404
 *     review) — so the library does not double;
 *   - the author, narrator and series links carry the credit's order
 *     (#404 review): "Terry Pratchett & Neil Gaiman" keeps which name
 *     comes first, and the links are rewritten only when they changed,
 *     only when a source names a credit, and never over a locked field;
 *   - the scan writes only a value the folder has: a folder that names no
 *     ASIN or subtitle leaves the book's alone — an ASIN from matching
 *     (#409) survives the next scan (#404 review);
 *   - a second scan of an unchanged library writes nothing;
 *   - books are flagged missing, never deleted — and a root folder whose
 *     files the scan did not see at all (empty, or unmounted under an
 *     empty mount point) leaves its books untouched, the way the library
 *     scan's `folder_empty` guard keeps a bad mount from marking the whole
 *     library missing (#637).
 *
 * The grouping seeds a new book with the folder's values — its title, its
 * year, its credits and its files' disc and track numbers — and a book
 * that exists is left to the read step (#405): the grouping writes only
 * its path, its missing mark and which files belong to it, so every value
 * comes from one writer — the fold, where the precedence setting decides
 * between the folder, the tags and the sidecars — and a scan that writes
 * the folder's values and a read that writes the tags' back no longer
 * write every book twice, every scan (#405 review). The fields a person
 * locks (#408) keep their value in both writers.
 */

/** What one root folder's scan wrote (or would have written). */
export interface AudiobookScanSummary {
  rootFolderId: string;
  /** The present file rows the scan had; no writes when the folder is empty. */
  files: number;
  /** The books the grouping found. */
  books: number;
  booksAdded: number;
  booksUpdated: number;
  filesAdded: number;
  filesUpdated: number;
  /** Books whose author, narrator or series links the scan rewrote. */
  linksRewritten: number;
  /** Books whose folder this scan did not find (#404: flagged, never deleted). */
  booksMarkedMissing: number;
  /** Books whose folder is back. */
  booksRestored: number;
}

export interface AudiobookScanStore {
  /** Groups one root folder's present files into books; writes what changed. */
  scanRootFolder(rootFolderId: string, options: AudiobookGroupOptions): Promise<AudiobookScanSummary>;
  /**
   * The root folder and the folder path a book sits in, for a single-book
   * rescan: null when the book is unknown or has no files to rescan. The
   * folder is relative to the root folder; '' is the root folder itself, a
   * loose file's book.
   */
  rescanTarget(bookId: string): Promise<{ rootFolderId: string; folder: string } | null>;
  /**
   * The books of a root folder the read step (#405) works on: the books
   * with at least one present audio file, oldest first, each with its
   * files' rows and the library file's facts the reader needs. A book
   * whose audio is all gone is left out — there is nothing to read.
   */
  loadBooksForReading(rootFolderId: string): Promise<AudiobookBookForReading[]>;
  /**
   * Writes what the read step (#405) folded for one book: the fields, the
   * credits, the chapters and the files' refined disc, track and play
   * order. A value the fold does not carry — null, an empty list, no
   * chapters — keeps what is stored, and a locked field keeps its value
   * whatever the fold says (#405). Only what changed is written, so a
   * second scan of an unchanged library writes nothing (#404's rule).
   */
  applyBookMetadata(update: AudiobookMetadataUpdate): Promise<AudiobookMetadataApplyResult>;
}

/**
 * A file of a book the read step works on. The library file's facts — the
 * reader needs them to open and probe it (#605) — come from the details
 * store's own row, which is the version the last scan saw; this carries
 * only the audiobook's own facts about the file.
 */
export interface AudiobookFileForReading {
  /** The audiobook_files row's id. */
  id: string;
  libraryFileId: string;
  /** Relative to the root folder. */
  path: string;
  role: AudiobookFileRole;
  discNumber: number | null;
  trackNumber: number | null;
  playOrder: number | null;
  /** Set when the last scan that completed did not find the file (#661). */
  missingSince: Date | null;
  /** Set when a second scan did not find it either (#637). */
  goneAt: Date | null;
  firstSeenAt: Date;
}

/** One book the read step works on. */
export interface AudiobookBookForReading {
  bookId: string;
  /** The book's stored path, absolute; null only for a book never scanned. */
  path: string | null;
  /**
   * The book's locks (#408): the read step reads a corrected play order
   * as the order, and every locked field keeps its value whatever the
   * fold says.
   */
  lockedFields: string[];
  files: AudiobookFileForReading[];
}

/**
 * What the read step (#405) wants written for one book. Every value the
 * fold does not carry keeps what is stored, except for the playtime.
 */
export interface AudiobookMetadataUpdate {
  bookId: string;
  /** The folded metadata, in the precedence setting's order already applied. */
  metadata: AudiobookMetadata;
  /** The book's chapters; null keeps what is stored. */
  chapters: AudiobookChapterSet | null;
  /** The book's total playtime; null when not every file says one, which clears it (#417). */
  durationMs: number | null;
  /** The audio files' refined disc, track and play order (#405). */
  files: Array<{
    libraryFileId: string;
    discNumber: number | null;
    trackNumber: number | null;
    playOrder: number;
  }>;
}

/** What the apply wrote, for the run's summary. */
export interface AudiobookMetadataApplyResult {
  updated: boolean;
  chaptersRewritten: boolean;
  linksRewritten: boolean;
  filesUpdated: boolean;
}

type AudiobookRow = typeof schema.audiobooks.$inferSelect;
type AudiobookFileRow = typeof schema.audiobookFiles.$inferSelect;

/** One book the root folder holds, with everything the scan compares against. */
interface ExistingBook {
  row: AudiobookRow;
  /** Its files, wherever they sit now. */
  files: Array<AudiobookFileRow & { inode: string; device: string }>;
  authors: Array<{ authorId: string; position: number | null }>;
  narrators: Array<{ narratorId: string; position: number | null }>;
  series: Array<{ seriesId: string; sequence: string | null }>;
}

/** A file row the grouping ran over, with the facts the matching compares. */
interface PresentRow {
  id: string;
  path: string;
  inode: string;
  device: string;
}

/**
 * The tables one scan's matching compares against, built once per scan:
 * rebuilding them per book grew the scan with the square of the library
 * (#404 review). `claimed` also is the matched set the missing marks
 * skip.
 */
interface ScanContext {
  /** A present file row, by its path and by its id. */
  rowByPath: Map<string, string>;
  rowById: Map<string, PresentRow>;
  /** The book a library file row points at, by the file row's id. */
  fileBook: Map<string, string>;
  /** A book's file row, by the library file's id. */
  fileRowByFile: Map<string, AudiobookFileRow>;
  /** The books a group of this scan already matched: one book, one group. */
  claimed: Set<string>;
}

function emptySummary(rootFolderId: string): AudiobookScanSummary {
  return {
    rootFolderId,
    files: 0,
    books: 0,
    booksAdded: 0,
    booksUpdated: 0,
    filesAdded: 0,
    filesUpdated: 0,
    linksRewritten: 0,
    booksMarkedMissing: 0,
    booksRestored: 0,
  };
}

/**
 * Whether the two lists hold the same entries, in the same order — the
 * comparison the scan's link rewrite makes, so a second scan of an
 * unchanged library writes nothing (#404).
 */
function sameOrder<A, B>(
  current: readonly A[],
  desired: readonly B[],
  sameEntry: (a: A, b: B) => boolean,
): boolean {
  if (current.length !== desired.length) return false;
  const entries = current[Symbol.iterator]();
  return desired.every((want) => {
    const next = entries.next();
    return !next.done && sameEntry(next.value, want);
  });
}

/** The credits in the same order, or not at all (#404 review). */
function sameCredits(
  current: ReadonlyArray<{ id: string; position: number | null }>,
  desired: ReadonlyArray<{ id: string; position: number }>,
): boolean {
  return sameOrder(current, desired, (a, b) => a.id === b.id && a.position === b.position);
}

/** Two lists of the same strings in the same order, or not at all (#405). */
function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const entries = b[Symbol.iterator]();
  return a.every((value) => {
    const next = entries.next();
    return !next.done && next.value === value;
  });
}

export function createAudiobookScanStore(db: MediarrDb): AudiobookScanStore {
  const {
    audiobooks,
    audiobookBookAuthors,
    audiobookBookNarrators,
    audiobookBookSeries,
    audiobookChapters,
    audiobookFiles,
    libraryFiles,
    rootFolders,
  } = schema;

  /**
   * The books this root folder holds, oldest first — the deterministic
   * order every tie breaks on. A book enters through its files' links, or
   * through its path: a root folder removed and added again leaves the
   * books behind while its file rows cascade away, and only the path says
   * they are the same books (#404 review). A loose file's book stores its
   * file's path, so the path names it too.
   */
  async function loadExisting(rootFolderId: string, rootPath: string): Promise<ExistingBook[]> {
    const linked = await db
      .selectDistinct({ bookId: audiobookFiles.bookId })
      .from(audiobookFiles)
      .innerJoin(libraryFiles, eq(audiobookFiles.libraryFileId, libraryFiles.id))
      .where(eq(libraryFiles.rootFolderId, rootFolderId));
    // LIKE escapes the root's own wildcards; the trailing % is the one
    // that matches the rest of the path. PostgreSQL's LIKE reads the
    // backslash escape by default — the one escapeLikePattern writes.
    const escaped = escapeLikePattern(rootPath);
    const underRoot = await db
      .select({ id: audiobooks.id })
      .from(audiobooks)
      .where(like(audiobooks.path, `${escaped}/%`));
    const bookIds = [
      ...new Set([...linked.map(({ bookId }) => bookId), ...underRoot.map(({ id }) => id)]),
    ];
    if (bookIds.length === 0) return [];
    const bookRows = await db
      .select()
      .from(audiobooks)
      .where(inArray(audiobooks.id, bookIds))
      .orderBy(asc(audiobooks.createdAt), asc(audiobooks.id));
    const [fileRows, authorRows, narratorRows, seriesRows] = await Promise.all([
      db
        .select({
          id: audiobookFiles.id,
          bookId: audiobookFiles.bookId,
          libraryFileId: audiobookFiles.libraryFileId,
          role: audiobookFiles.role,
          discNumber: audiobookFiles.discNumber,
          trackNumber: audiobookFiles.trackNumber,
          playOrder: audiobookFiles.playOrder,
          inode: libraryFiles.inode,
          device: libraryFiles.device,
        })
        .from(audiobookFiles)
        .innerJoin(libraryFiles, eq(audiobookFiles.libraryFileId, libraryFiles.id))
        .where(inArray(audiobookFiles.bookId, bookIds)),
      db.select().from(audiobookBookAuthors).where(inArray(audiobookBookAuthors.bookId, bookIds)),
      db.select().from(audiobookBookNarrators).where(inArray(audiobookBookNarrators.bookId, bookIds)),
      db.select().from(audiobookBookSeries).where(inArray(audiobookBookSeries.bookId, bookIds)),
    ]);
    return bookRows.map((row) => ({
      row,
      files: fileRows.filter((file) => file.bookId === row.id),
      authors: authorRows
        .filter(({ bookId }) => bookId === row.id)
        .map(({ authorId, position }) => ({ authorId, position })),
      narrators: narratorRows
        .filter(({ bookId }) => bookId === row.id)
        .map(({ narratorId, position }) => ({ narratorId, position })),
      series: seriesRows
        .filter(({ bookId }) => bookId === row.id)
        .map(({ seriesId, sequence }) => ({ seriesId, sequence })),
    }));
  }

  /** Writes one group's book, its links and its files; returns the book's id. */
  async function writeGroup(
    tx: Transaction,
    rootPath: string,
    group: AudiobookGroup,
    existing: ExistingBook[],
    ctx: ScanContext,
    summary: AudiobookScanSummary,
  ): Promise<string> {
    const { rowByPath, rowById, fileBook, fileRowByFile, claimed } = ctx;
    // A loose file's book sits at its file's path: every loose book once
    // had the root folder as its path, and the match by path then took
    // the first loose book there (#404 review).
    const absPath = `${rootPath}/${group.looseFile ?? group.folder}`;
    const fileIds = group.files
      .map(({ path }) => rowByPath.get(path))
      .filter((id): id is string => id !== undefined);
    // The books this group may still take: one book is matched to only
    // one group in a scan (#404 review) — a book a group already matched
    // is out, and the group whose files pointed at it takes the book that
    // was in its folder before, or a new one.
    const candidates = existing.filter(({ row }) => !claimed.has(row.id));

    // The book that was in this group's folder, ahead of the files'
    // links: a book with no files sits at its path — a stray file that
    // merged two folders and is gone again leaves the folder's own book
    // behind while the group's files point at the merged one (#404
    // review). The links consulted first would hand the group the merged
    // book that won, and the folder's own book would stay missing for
    // good. The "no files" condition matters: a renamed folder still has
    // to be found by its links.
    let book = candidates.find(({ row, files }) => files.length === 0 && row.path === absPath);

    // The files' current book: the scanner keeps rows across moves (#661),
    // so a renamed folder's files still point at their book.
    const linkedIds = [
      ...new Set(
        fileIds
          .map((id) => fileBook.get(id))
          .filter((bookId): bookId is string => bookId !== undefined && !claimed.has(bookId)),
      ),
    ];
    // One book, or the book holding the most of the group's files; the
    // oldest book breaks a tie, the load order's rule.
    if (book === undefined) {
      if (linkedIds.length === 1) {
        book = candidates.find(({ row }) => row.id === linkedIds[0]);
      } else if (linkedIds.length > 1) {
        const counts = new Map<string, number>();
        for (const id of fileIds) {
          const bookId = fileBook.get(id);
          if (bookId !== undefined && !claimed.has(bookId)) {
            counts.set(bookId, (counts.get(bookId) ?? 0) + 1);
          }
        }
        let bestId: string | undefined;
        let bestCount = 0;
        for (const candidate of candidates) {
          const count = counts.get(candidate.row.id) ?? 0;
          if (count > bestCount) {
            bestCount = count;
            bestId = candidate.row.id;
          }
        }
        book = candidates.find(({ row }) => row.id === bestId);
      }
    }
    // The folder path, for a book whose files left no links. Every group
    // sits at its own path — a loose file's book at its file's — so the
    // match takes the book that was in that folder (#404 review).
    if (book === undefined) book = candidates.find(({ row }) => row.path === absPath);
    // The files' inodes, for a book whose folder and links are both gone:
    // the same file under another name is the same book (#404).
    if (book === undefined) {
      const inodes = new Set(
        fileIds
          .map((id) => {
            const row = rowById.get(id);
            return row === undefined ? '' : `${row.device}:${row.inode}`;
          })
          .filter((inode) => inode !== ''),
      );
      let best: ExistingBook | undefined;
      let bestCount = 0;
      for (const candidate of candidates) {
        const overlap = candidate.files.filter(({ inode, device }) => inodes.has(`${device}:${inode}`))
          .length;
        if (overlap > bestCount) {
          bestCount = overlap;
          best = candidate;
        }
      }
      book = best;
    }

    const current = book?.row;
    let bookId: string;
    if (current === undefined) {
      const [inserted] = await tx
        .insert(audiobooks)
        .values({
          title: group.title,
          subtitle: group.subtitle,
          asin: group.asin,
          path: absPath,
          publishDate: group.year === null ? null : `${group.year}-01-01`,
          publishPrecision: group.year === null ? null : 'year',
        })
        .returning();
      if (inserted === undefined) throw new Error('Audiobook insert returned no row');
      bookId = inserted.id;
      claimed.add(bookId);
      summary.booksAdded += 1;
    } else {
      bookId = current.id;
      claimed.add(bookId);
      // A book that exists is left to the read step (#405): the grouping
      // writes only the path and the missing mark here. The title, the
      // subtitle, the ASIN, the date and the credits come from the fold
      // alone — the grouping writing the folder's values and the read
      // step writing the tags' back wrote every book twice, every scan,
      // and the fold is where the precedence setting decides (#405
      // review).
      const patch: Partial<AudiobookRow> = {};
      if (current.path !== absPath) patch.path = absPath;
      if (current.missingSince !== null) {
        patch.missingSince = null;
        summary.booksRestored += 1;
      }
      if (Object.keys(patch).length > 0) {
        await tx.update(audiobooks).set(patch).where(eq(audiobooks.id, bookId));
        summary.booksUpdated += 1;
      }
    }

    // The credits, in the order the folder names them (#404 review): a new
    // book starts with the folder's credits, and a book that exists takes
    // them from the fold alone — which carries the folder's names as its
    // first source (#405 review). The links are rewritten only when the
    // order or the names changed, so a second scan of an unchanged library
    // writes nothing.
    if (current === undefined) {
      if (group.authors.length > 0) {
        const desiredAuthors: Array<{ authorId: string; position: number }> = [];
        for (const [index, name] of group.authors.entries()) {
          desiredAuthors.push({ authorId: await findOrCreateAuthor(tx, name), position: index + 1 });
        }
        if (
          !sameCredits(
            (book?.authors ?? []).map(({ authorId, position }) => ({ id: authorId, position })),
            desiredAuthors.map(({ authorId, position }) => ({ id: authorId, position })),
          )
        ) {
          await tx.delete(audiobookBookAuthors).where(eq(audiobookBookAuthors.bookId, bookId));
          await tx
            .insert(audiobookBookAuthors)
            .values(desiredAuthors.map(({ authorId, position }) => ({ bookId, authorId, position })));
          summary.linksRewritten += 1;
        }
      }
      if (group.narrators.length > 0) {
        const desiredNarrators: Array<{ narratorId: string; position: number }> = [];
        for (const [index, name] of group.narrators.entries()) {
          desiredNarrators.push({
            narratorId: await findOrCreateNarrator(tx, name),
            position: index + 1,
          });
        }
        if (
          !sameCredits(
            (book?.narrators ?? []).map(({ narratorId, position }) => ({ id: narratorId, position })),
            desiredNarrators.map(({ narratorId, position }) => ({ id: narratorId, position })),
          )
        ) {
          await tx.delete(audiobookBookNarrators).where(eq(audiobookBookNarrators.bookId, bookId));
          await tx
            .insert(audiobookBookNarrators)
            .values(desiredNarrators.map(({ narratorId, position }) => ({ bookId, narratorId, position })));
          summary.linksRewritten += 1;
        }
      }
      if (group.series !== null) {
        const desiredSeries: Array<{ seriesId: string; sequence: string | null }> = [
          { seriesId: await findOrCreateSeries(tx, group.series), sequence: group.sequence },
        ];
        const currentSeries = book?.series ?? [];
        const seriesChanged = !sameOrder(currentSeries, desiredSeries, (a, b) =>
          a.seriesId === b.seriesId && a.sequence === b.sequence,
        );
        if (seriesChanged) {
          await tx.delete(audiobookBookSeries).where(eq(audiobookBookSeries.bookId, bookId));
          await tx
            .insert(audiobookBookSeries)
            .values(desiredSeries.map(({ seriesId, sequence }) => ({ bookId, seriesId, sequence })));
          summary.linksRewritten += 1;
        }
      }
    }

    // The book's files: one library file belongs to one book, so a file
    // that regrouped into another book has its row re-pointed, not
    // duplicated (#403). A file row that exists keeps its disc, track and
    // play order: those come from the fold alone (#405 review) — the
    // grouping writing the folder's numbers back over them wrote every
    // file twice, every scan. A new file row starts with the folder's
    // numbers, the way a new book starts with the folder's values —
    // except in a book whose play order a person corrected (#408): the
    // new file joins the end of that order, the folder's number would
    // land inside an order a hand set, and the correction stands. The
    // joining number counts up one file at a time (#408 review): the
    // book's files do not change inside the loop, so every file taking
    // "the highest plus one" from the same snapshot got one number and
    // the order guessed — and only audio files take a number, a cover or
    // a sidecar keeps its null. A file that moves in from another book
    // joins the end too: its old number belongs to the order it left. A
    // file that leaves never renumbers what is left: its row goes with
    // the file (#661) and the order around it is untouched.
    let nextFreeOrder: number | null = null;
    if (book !== undefined && book.row.lockedFields.includes('playOrder')) {
      nextFreeOrder =
        book.files.reduce((max, { playOrder: order }) => Math.max(max, order ?? 0), 0) + 1;
    }
    let hasNewAudio = false;
    for (const file of group.files) {
      const libraryFileId = rowByPath.get(file.path);
      if (libraryFileId === undefined) continue;
      const existingFile = fileRowByFile.get(libraryFileId);
      if (file.role === 'audio' && existingFile?.bookId !== bookId) hasNewAudio = true;
      if (existingFile === undefined) {
        let playOrder = file.playOrder;
        if (nextFreeOrder !== null && file.role === 'audio') {
          playOrder = nextFreeOrder;
          nextFreeOrder += 1;
        }
        await tx.insert(audiobookFiles).values({
          bookId,
          libraryFileId,
          role: file.role,
          discNumber: file.discNumber,
          trackNumber: file.trackNumber,
          playOrder,
        });
        summary.filesAdded += 1;
      } else if (existingFile.bookId !== bookId || existingFile.role !== file.role) {
        // A file that moves in from another book joins the end of a
        // corrected order (#408 review); in any other book it keeps its
        // number until the fold renumbers it (#405).
        const patch: { bookId: string; role: AudiobookFileRole; playOrder?: number } = {
          bookId,
          role: file.role,
        };
        if (
          existingFile.bookId !== bookId &&
          nextFreeOrder !== null &&
          file.role === 'audio'
        ) {
          patch.playOrder = nextFreeOrder;
          nextFreeOrder += 1;
        }
        await tx.update(audiobookFiles).set(patch).where(eq(audiobookFiles.id, existingFile.id));
        summary.filesUpdated += 1;
      }
    }
    // The length is that of the files from before, until the read step adds
    // them up again (#417).
    if (hasNewAudio && current !== undefined && current.durationMs !== null) {
      await tx.update(audiobooks).set({ durationMs: null }).where(eq(audiobooks.id, bookId));
    }
    return bookId;
  }

  return {
    async scanRootFolder(rootFolderId, options) {
      const summary = emptySummary(rootFolderId);
      const [root] = await db
        .select()
        .from(rootFolders)
        .where(eq(rootFolders.id, rootFolderId))
        .limit(1);
      if (root === undefined) return summary;
      const presentRows = await db
        .select({
          id: libraryFiles.id,
          path: libraryFiles.path,
          inode: libraryFiles.inode,
          device: libraryFiles.device,
        })
        .from(libraryFiles)
        .where(and(eq(libraryFiles.rootFolderId, rootFolderId), isNull(libraryFiles.missingSince)));
      // No files at all: an empty root folder, or one mounted over by an
      // empty mount point. Its books stay as they are (#404) — the same
      // guard the library scan's `folder_empty` is (#637).
      if (presentRows.length === 0) return summary;
      summary.files = presentRows.length;
      const groups = groupAudiobookFiles(
        presentRows.map(({ path }) => path),
        options,
      );
      summary.books = groups.length;
      const existing = await loadExisting(rootFolderId, root.path);
      // The matching tables are built once per scan (#404 review): every
      // book rebuilding them from the whole root folder's files grew the
      // scan with the square of the library.
      const rowByPath = new Map<string, string>();
      const rowById = new Map<string, PresentRow>();
      for (const row of presentRows) {
        rowByPath.set(row.path, row.id);
        rowById.set(row.id, row);
      }
      const fileBook = new Map<string, string>();
      const fileRowByFile = new Map<string, AudiobookFileRow>();
      for (const candidate of existing) {
        for (const file of candidate.files) {
          fileBook.set(file.libraryFileId, candidate.row.id);
          fileRowByFile.set(file.libraryFileId, file);
        }
      }
      const ctx: ScanContext = {
        rowByPath,
        rowById,
        fileBook,
        fileRowByFile,
        claimed: new Set(),
      };
      const seenAt = new Date();
      await db.transaction(async (tx) => {
        for (const group of groups) {
          await writeGroup(tx, root.path, group, existing, ctx, summary);
        }
        // The books whose folder this scan did not find are flagged, never
        // deleted (#404): the first scan that misses them sets it, a later
        // one that finds them clears it. The timestamp stays the first
        // miss's, like the file rows' (#661).
        for (const candidate of existing) {
          if (ctx.claimed.has(candidate.row.id) || candidate.row.missingSince !== null) continue;
          await tx
            .update(audiobooks)
            .set({ missingSince: seenAt })
            .where(eq(audiobooks.id, candidate.row.id));
          summary.booksMarkedMissing += 1;
        }
      });
      return summary;
    },

    async rescanTarget(bookId) {
      const [book] = await db
        .select()
        .from(audiobooks)
        .where(eq(audiobooks.id, bookId))
        .limit(1);
      if (book === undefined) return null;
      const [file] = await db
        .select({ rootFolderId: libraryFiles.rootFolderId, path: libraryFiles.path })
        .from(audiobookFiles)
        .innerJoin(libraryFiles, eq(audiobookFiles.libraryFileId, libraryFiles.id))
        .where(eq(audiobookFiles.bookId, bookId))
        .limit(1);
      if (file === undefined) return null;
      const [root] = await db
        .select()
        .from(rootFolders)
        .where(eq(rootFolders.id, file.rootFolderId))
        .limit(1);
      if (root === undefined) return null;
      // A loose file's book stores its file's path (#404 review): a file
      // sitting at the book's path is the loose book's own, and the whole
      // root folder's scan is its rescan. The file's path is relative to
      // the root folder, the book's is absolute.
      if (book.path !== null && book.path === `${root.path}/${file.path}`) {
        return { rootFolderId: root.id, folder: '' };
      }
      const folder =
        book.path !== null && book.path !== root.path ? book.path.slice(root.path.length + 1) : '';
      return { rootFolderId: root.id, folder };
    },

    async loadBooksForReading(rootFolderId) {
      const fileRows = await db
        .select({
          bookId: audiobookFiles.bookId,
          id: audiobookFiles.id,
          libraryFileId: audiobookFiles.libraryFileId,
          role: audiobookFiles.role,
          discNumber: audiobookFiles.discNumber,
          trackNumber: audiobookFiles.trackNumber,
          playOrder: audiobookFiles.playOrder,
          path: libraryFiles.path,
          missingSince: libraryFiles.missingSince,
          goneAt: libraryFiles.goneAt,
          firstSeenAt: libraryFiles.firstSeenAt,
        })
        .from(audiobookFiles)
        .innerJoin(libraryFiles, eq(audiobookFiles.libraryFileId, libraryFiles.id))
        .where(eq(libraryFiles.rootFolderId, rootFolderId));
      const bookIds = [...new Set(fileRows.map(({ bookId }) => bookId))];
      if (bookIds.length === 0) return [];
      // The books in the load order every tie breaks on: oldest first (#404).
      const bookRows = await db
        .select({
          id: audiobooks.id,
          path: audiobooks.path,
          lockedFields: audiobooks.lockedFields,
        })
        .from(audiobooks)
        .where(inArray(audiobooks.id, bookIds))
        .orderBy(asc(audiobooks.createdAt), asc(audiobooks.id));
      const pathById = new Map(bookRows.map(({ id, path }) => [id, path]));
      return bookRows
        .map(({ id, lockedFields }) => ({
          bookId: id,
          path: pathById.get(id) ?? null,
          lockedFields,
          // The files sorted by their path, so a run reads the same order
          // whatever order the rows come back in.
          files: fileRows
            .filter((file) => file.bookId === id)
            .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
        }))
        // A book whose audio is all gone has nothing for the read step to
        // read; the grouping flags it missing (#404) and it stays that way.
        .filter(({ files }) =>
          files.some(({ role, missingSince }) => role === 'audio' && missingSince === null),
        );
    },

    async applyBookMetadata(update) {
      const result: AudiobookMetadataApplyResult = {
        updated: false,
        chaptersRewritten: false,
        linksRewritten: false,
        filesUpdated: false,
      };
      await db.transaction(async (tx) => {
        // The book is read with its row held (#408 review): the read step
        // reads the book and writes later, and without the row a title
        // saved meanwhile landed between the two — the fold wrote over it
        // and the field stayed locked with the wrong value. Holding the
        // row, the fold reads the locks the edit just took and keeps
        // them.
        const [book] = await tx
          .select()
          .from(audiobooks)
          .where(eq(audiobooks.id, update.bookId))
          .limit(1)
          .for('update');
        if (book === undefined) return;
        const locked = book.lockedFields;
        const metadata = update.metadata;
        // Only a value the fold has is written, the way the grouping writes
        // only what the folder names (#404 review) — an ASIN from matching
        // (#409) survives the next scan — and every field a person locks
        // (#408) keeps its value whatever the fold says (#405 review: the
        // locks were ignored for the description, the publisher, the
        // language, the ISBN, the genres, the tags, the explicit and the
        // abridged flags, and for the chapters).
        const patch: Partial<AudiobookRow> = {};
        if (
          metadata.title !== null &&
          !locked.includes('title') &&
          book.title !== metadata.title
        ) {
          patch.title = metadata.title;
        }
        if (
          metadata.subtitle !== null &&
          !locked.includes('subtitle') &&
          book.subtitle !== metadata.subtitle
        ) {
          patch.subtitle = metadata.subtitle;
        }
        // The description is sanitized on the way in (#408): a sidecar or
        // a provider carries HTML, and every reader gets safe text. A row
        // written before #408 holds its markup until the next read finds
        // it clean and rewrites it. A description that cleans to nothing
        // stores as null, the way the other fields hold their empty
        // (#408 review): the fold carries `<p></p>`, and the column holds
        // null for it — not an empty text — however the sidecar wrote it.
        if (metadata.description !== null && !locked.includes('description')) {
          const cleaned = sanitizeAudiobookDescription(metadata.description);
          const description = cleaned === '' ? null : cleaned;
          if (book.description !== description) {
            patch.description = description;
          }
        }
        if (
          metadata.publisher !== null &&
          !locked.includes('publisher') &&
          book.publisher !== metadata.publisher
        ) {
          patch.publisher = metadata.publisher;
        }
        // The date and its precision are one value (#596); each keeps its
        // own lock, the way the grouping seeds them (#404).
        if (metadata.publishDate !== null && metadata.publishPrecision !== null) {
          if (!locked.includes('publishDate') && book.publishDate !== metadata.publishDate) {
            patch.publishDate = metadata.publishDate;
          }
          if (
            !locked.includes('publishPrecision') &&
            book.publishPrecision !== metadata.publishPrecision
          ) {
            patch.publishPrecision = metadata.publishPrecision;
          }
        }
        if (
          metadata.language !== null &&
          !locked.includes('language') &&
          book.language !== metadata.language
        ) {
          patch.language = metadata.language;
        }
        if (metadata.asin !== null && !locked.includes('asin') && book.asin !== metadata.asin) {
          patch.asin = metadata.asin;
        }
        if (
          metadata.isbn !== null &&
          !locked.includes('isbn') &&
          book.isbn !== metadata.isbn
        ) {
          patch.isbn = metadata.isbn;
        }
        if (
          metadata.explicit !== null &&
          !locked.includes('explicit') &&
          book.explicit !== metadata.explicit
        ) {
          patch.explicit = metadata.explicit;
        }
        if (
          metadata.abridged !== null &&
          !locked.includes('abridged') &&
          book.abridged !== metadata.abridged
        ) {
          patch.abridged = metadata.abridged;
        }
        // Also null: a length from before some files came would end the book
        // too early for its listeners, and move their bookmarks (#417).
        if (book.durationMs !== update.durationMs) {
          patch.durationMs = update.durationMs;
        }
        // A list only lands when the fold carries one (#404's rule for the
        // credits, over the genres and tags).
        if (
          metadata.genres.length > 0 &&
          !locked.includes('genres') &&
          !sameStrings(book.genres, metadata.genres)
        ) {
          patch.genres = metadata.genres;
        }
        if (
          metadata.tags.length > 0 &&
          !locked.includes('tags') &&
          !sameStrings(book.tags, metadata.tags)
        ) {
          patch.tags = metadata.tags;
        }
        if (Object.keys(patch).length > 0) {
          await tx.update(audiobooks).set(patch).where(eq(audiobooks.id, update.bookId));
          result.updated = true;
        }

        // The credits, in the order the fold names them: the links are
        // rewritten only when they changed, and never over a locked field
        // (#404 review, #405).
        if (!locked.includes('authors') && metadata.authors.length > 0) {
          const desiredAuthors: Array<{ authorId: string; position: number }> = [];
          for (const [index, name] of metadata.authors.entries()) {
            desiredAuthors.push({ authorId: await findOrCreateAuthor(tx, name), position: index + 1 });
          }
          const currentAuthors = await tx
            .select()
            .from(audiobookBookAuthors)
            .where(eq(audiobookBookAuthors.bookId, update.bookId));
          if (
            !sameCredits(
              currentAuthors.map(({ authorId, position }) => ({ id: authorId, position })),
              desiredAuthors.map(({ authorId, position }) => ({ id: authorId, position })),
            )
          ) {
            await tx.delete(audiobookBookAuthors).where(eq(audiobookBookAuthors.bookId, update.bookId));
            await tx
              .insert(audiobookBookAuthors)
              .values(desiredAuthors.map(({ authorId, position }) => ({ bookId: update.bookId, authorId, position })));
            result.linksRewritten = true;
          }
        }
        if (!locked.includes('narrators') && metadata.narrators.length > 0) {
          const desiredNarrators: Array<{ narratorId: string; position: number }> = [];
          for (const [index, name] of metadata.narrators.entries()) {
            desiredNarrators.push({
              narratorId: await findOrCreateNarrator(tx, name),
              position: index + 1,
            });
          }
          const currentNarrators = await tx
            .select()
            .from(audiobookBookNarrators)
            .where(eq(audiobookBookNarrators.bookId, update.bookId));
          if (
            !sameCredits(
              currentNarrators.map(({ narratorId, position }) => ({ id: narratorId, position })),
              desiredNarrators.map(({ narratorId, position }) => ({ id: narratorId, position })),
            )
          ) {
            await tx
              .delete(audiobookBookNarrators)
              .where(eq(audiobookBookNarrators.bookId, update.bookId));
            await tx
              .insert(audiobookBookNarrators)
              .values(
                desiredNarrators.map(({ narratorId, position }) => ({
                  bookId: update.bookId,
                  narratorId,
                  position,
                })),
              );
            result.linksRewritten = true;
          }
        }
        if (!locked.includes('series') && metadata.series !== null) {
          const desiredSeries: Array<{ seriesId: string; sequence: string | null }> = [
            { seriesId: await findOrCreateSeries(tx, metadata.series.name), sequence: metadata.series.sequence },
          ];
          const currentSeries = await tx
            .select()
            .from(audiobookBookSeries)
            .where(eq(audiobookBookSeries.bookId, update.bookId));
          const seriesChanged = !sameOrder(currentSeries, desiredSeries, (a, b) =>
            a.seriesId === b.seriesId && a.sequence === b.sequence,
          );
          if (seriesChanged) {
            await tx.delete(audiobookBookSeries).where(eq(audiobookBookSeries.bookId, update.bookId));
            await tx
              .insert(audiobookBookSeries)
              .values(desiredSeries.map(({ seriesId, sequence }) => ({ bookId: update.bookId, seriesId, sequence })));
            result.linksRewritten = true;
          }
        }

        // The chapters: replaced only when the set changed, so a second run
        // of an unchanged library writes nothing (#404's rule, #405), and
        // never over a locked field (#405 review). A chapter whose source
        // says no end — the merge fills them, but a damaged set must not
        // store a null the column rejects — ends where it starts.
        if (
          update.chapters !== null &&
          update.chapters.chapters.length > 0 &&
          !locked.includes('chapters')
        ) {
          const source = update.chapters.source;
          const desired = update.chapters.chapters.map((chapter) => ({
            startMs: chapter.startMs,
            endMs: chapter.endMs ?? chapter.startMs,
            title: chapter.title,
          }));
          const current = await tx
            .select()
            .from(audiobookChapters)
            .where(eq(audiobookChapters.bookId, update.bookId))
            .orderBy(asc(audiobookChapters.chapterOrder));
          const changed =
            current.length !== desired.length ||
            !sameOrder(
              current.map(({ startMs, endMs, title, source: stored }) => ({ startMs, endMs, title, stored })),
              desired.map(({ startMs, endMs, title }) => ({ startMs, endMs, title, stored: source })),
              (a, b) =>
                a.startMs === b.startMs &&
                a.endMs === b.endMs &&
                a.title === b.title &&
                a.stored === b.stored,
            );
          if (changed) {
            await tx.delete(audiobookChapters).where(eq(audiobookChapters.bookId, update.bookId));
            await tx.insert(audiobookChapters).values(
              desired.map(({ startMs, endMs, title }, index) => ({
                bookId: update.bookId,
                chapterOrder: index + 1,
                startMs,
                endMs,
                title,
                source,
              })),
            );
            result.chaptersRewritten = true;
          }
        }

        // The files' refined disc, track and play order: the tags' numbers
        // stand in for the ones the names carried (#405). Only the audio
        // files are in the update; the rest keep their null play order.
        // One query for the whole set: asking per file took the read step
        // minutes over a folder of thousands (#405 review). A play order a
        // person corrected is locked like any other field (#408): the
        // tags' numbers still refine disc and track, but the corrected
        // order stays whatever the tags say.
        const orderLocked = locked.includes('playOrder');
        if (update.files.length > 0) {
          const rows = await tx
            .select()
            .from(audiobookFiles)
            .where(
              inArray(
                audiobookFiles.libraryFileId,
                update.files.map(({ libraryFileId }) => libraryFileId),
              ),
            );
          const byFile = new Map<string, AudiobookFileRow>(
            rows.map((row) => [row.libraryFileId, row]),
          );
          for (const file of update.files) {
            const existing = byFile.get(file.libraryFileId);
            if (existing === undefined) continue;
            const playOrder = orderLocked ? existing.playOrder : file.playOrder;
            if (
              existing.discNumber !== file.discNumber ||
              existing.trackNumber !== file.trackNumber ||
              existing.playOrder !== playOrder
            ) {
              await tx
                .update(audiobookFiles)
                .set({
                  discNumber: file.discNumber,
                  trackNumber: file.trackNumber,
                  playOrder,
                })
                .where(eq(audiobookFiles.id, existing.id));
              result.filesUpdated = true;
            }
          }
        }
      });
      return result;
    },
  };
}