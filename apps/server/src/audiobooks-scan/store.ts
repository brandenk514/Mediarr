import { and, asc, eq, inArray, isNull, like } from 'drizzle-orm';
import { escapeLikePattern, schema, type MediarrDb } from '@mediarr/db';
import {
  groupAudiobookFiles,
  type AudiobookGroup,
  type AudiobookGroupOptions,
} from '@mediarr/module-audiobooks';
import type { Transaction } from '../management/remove.js';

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
 *     comes first, and the scan rewrites a book's links only when they
 *     changed, only when the folder names a credit, and never over a
 *     locked field;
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
 * The scan owns the rows it fills — title, folder, files, and the author,
 * narrator and series links — until the metadata integration (#407) adds
 * provenance; the fields a person locks (#408) keep their value here, the
 * way the metadata refresh will leave them alone (#409).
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

export function createAudiobookScanStore(db: MediarrDb): AudiobookScanStore {
  const {
    audiobooks,
    audiobookAuthors,
    audiobookNarrators,
    audiobookSeries,
    audiobookBookAuthors,
    audiobookBookNarrators,
    audiobookBookSeries,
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

  async function findOrCreateAuthor(tx: Transaction, name: string): Promise<string> {
    const [existing] = await tx
      .select({ id: audiobookAuthors.id })
      .from(audiobookAuthors)
      .where(eq(audiobookAuthors.name, name))
      .orderBy(asc(audiobookAuthors.createdAt), asc(audiobookAuthors.id))
      .limit(1);
    if (existing !== undefined) return existing.id;
    const [created] = await tx.insert(audiobookAuthors).values({ name }).returning();
    if (created === undefined) throw new Error('Audiobook author insert returned no row');
    return created.id;
  }

  async function findOrCreateNarrator(tx: Transaction, name: string): Promise<string> {
    const [existing] = await tx
      .select({ id: audiobookNarrators.id })
      .from(audiobookNarrators)
      .where(eq(audiobookNarrators.name, name))
      .orderBy(asc(audiobookNarrators.createdAt), asc(audiobookNarrators.id))
      .limit(1);
    if (existing !== undefined) return existing.id;
    const [created] = await tx.insert(audiobookNarrators).values({ name }).returning();
    if (created === undefined) throw new Error('Audiobook narrator insert returned no row');
    return created.id;
  }

  async function findOrCreateSeries(tx: Transaction, name: string): Promise<string> {
    const [existing] = await tx
      .select({ id: audiobookSeries.id })
      .from(audiobookSeries)
      .where(eq(audiobookSeries.name, name))
      .orderBy(asc(audiobookSeries.createdAt), asc(audiobookSeries.id))
      .limit(1);
    if (existing !== undefined) return existing.id;
    const [created] = await tx.insert(audiobookSeries).values({ name }).returning();
    if (created === undefined) throw new Error('Audiobook series insert returned no row');
    return created.id;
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
    const locked = current?.lockedFields ?? [];
    // The published year seeds the publish date at year precision — the
    // first of the year, #596's convention — only while no provider has
    // reported one (#407); a person's locked fields keep their value.
    const seedYear = group.year !== null && current !== undefined && current.publishDate === null;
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
      const patch: Partial<AudiobookRow> = {};
      if (!locked.includes('title') && current.title !== group.title) patch.title = group.title;
      // Only a value the folder carries is written: a folder that names no
      // ASIN or subtitle leaves the book's alone — an ASIN from matching
      // (#409) would otherwise be gone after the next scan (#404 review).
      if (
        !locked.includes('subtitle') &&
        group.subtitle !== null &&
        current.subtitle !== group.subtitle
      ) {
        patch.subtitle = group.subtitle;
      }
      if (!locked.includes('asin') && group.asin !== null && current.asin !== group.asin) {
        patch.asin = group.asin;
      }
      if (current.path !== absPath) patch.path = absPath;
      if (current.missingSince !== null) {
        patch.missingSince = null;
        summary.booksRestored += 1;
      }
      if (seedYear && group.year !== null) {
        if (!locked.includes('publishDate')) patch.publishDate = `${group.year}-01-01`;
        if (!locked.includes('publishPrecision')) patch.publishPrecision = 'year';
      }
      if (Object.keys(patch).length > 0) {
        await tx.update(audiobooks).set(patch).where(eq(audiobooks.id, bookId));
        summary.booksUpdated += 1;
      }
    }

    // The credits, in the order the folder names them (#404 review): the
    // links are rewritten only when the order or the names changed, so a
    // second scan of an unchanged library writes nothing. A locked field
    // keeps its value — with the authors locked a scan put a removed
    // author back before (#404 review) — and a folder that names no credit
    // leaves the book's credits alone, the way it leaves an ASIN it does
    // not name (#404 review): only a value the folder has is written.
    if (!locked.includes('authors') && group.authors.length > 0) {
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
    if (!locked.includes('narrators') && group.narrators.length > 0) {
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
    if (!locked.includes('series') && group.series !== null) {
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

    // The book's files: one library file belongs to one book, so a file
    // that regrouped into another book has its row re-pointed, not
    // duplicated (#403).
    for (const file of group.files) {
      const libraryFileId = rowByPath.get(file.path);
      if (libraryFileId === undefined) continue;
      const existingFile = fileRowByFile.get(libraryFileId);
      if (existingFile === undefined) {
        await tx.insert(audiobookFiles).values({
          bookId,
          libraryFileId,
          role: file.role,
          discNumber: file.discNumber,
          trackNumber: file.trackNumber,
          playOrder: file.playOrder,
        });
        summary.filesAdded += 1;
      } else if (
        existingFile.bookId !== bookId ||
        existingFile.role !== file.role ||
        existingFile.discNumber !== file.discNumber ||
        existingFile.trackNumber !== file.trackNumber ||
        existingFile.playOrder !== file.playOrder
      ) {
        await tx
          .update(audiobookFiles)
          .set({
            bookId,
            role: file.role,
            discNumber: file.discNumber,
            trackNumber: file.trackNumber,
            playOrder: file.playOrder,
          })
          .where(eq(audiobookFiles.id, existingFile.id));
        summary.filesUpdated += 1;
      }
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
  };
}