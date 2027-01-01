/**
 * The audiobook editing store (M24, issue #408): hand corrections written
 * into the module's rows. Every field an edit writes is locked on the
 * book — the scan's grouping and the read step (#405) leave locked fields
 * alone, and the provider matching (#409) will too — and a lock is lifted
 * again through the locks route.
 *
 * The library-wide operations carry the same rule one step further: an
 * author renamed across the library, a tag removed from every book — each
 * locks the field it touched on every book it touched. The reason is the
 * same in both cases: the next scan's fold still carries the old value
 * from the folder names and the sidecars, and without the lock the fold
 * would rewrite the correction away on the next scan (#408: "a rescan
 * after an edit keeps the edited values").
 *
 * A description is sanitized on the way in (#408): a provider or a sidecar
 * carries HTML, and every reader gets safe text. The ASIN is upper-cased
 * the way the `metadata.json` sidecar reads it (#405), and the publish
 * date and its precision are one value — both or neither (#596). Credits
 * are found or created by their exact name through the scan's resolver,
 * so an edit and a scan agree on who is who.
 */

import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { dedupeNames, sanitizeAudiobookDescription } from '@mediarr/module-audiobooks';
import type {
  AudiobookBatchEditRequest,
  AudiobookCountResponse,
  AudiobookDto,
  AudiobookEditRequest,
  AudiobookLockableField,
  AudiobookRenameRequest,
} from '@mediarr/shared';
import { ManagementError } from '../management/service.js';
import type { Transaction } from '../management/remove.js';
import { findOrCreateAuthor, findOrCreateNarrator, findOrCreateSeries } from '../audiobooks-scan/credits.js';

type AudiobookRow = typeof schema.audiobooks.$inferSelect;

/** A credit row after a rename or a merge; the three DTOs share the shape. */
export interface AudiobookEntityDto {
  id: string;
  name: string;
  sortName: string | null;
  /** Full ISO-8601 timestamp. */
  createdAt: string;
}

/** The lists a batch edit can append to (#408); `set` carries the rest. */
type AudiobookBatchAdd = NonNullable<AudiobookBatchEditRequest['add']>;

/** One series of a book, at the sequence the edit gives it (#408). */
interface SeriesEntry {
  name: string;
  sequence: string | null;
}

export interface AudiobookEditStore {
  /**
   * Edit one book: every field the edit names is written and locked, every
   * field it leaves out keeps its stored value (#408).
   */
  editBook(bookId: string, edit: AudiobookEditRequest): Promise<AudiobookDto>;
  /**
   * Replace a book's lock list (#408): an empty list lifts every lock, a
   * field the list carries is locked without being edited.
   */
  setLocks(bookId: string, lockedFields: AudiobookLockableField[]): Promise<AudiobookDto>;
  /**
   * Correct a book's play order (#408): the audio files in the order they
   * should play, first is 1. The list must name every audio file of the
   * book exactly once; the correction locks the play order, and the read
   * step (#405) keeps it from then on.
   */
  setPlayOrder(bookId: string, libraryFileIds: string[]): Promise<AudiobookDto>;
  /**
   * Batch edit across many books (#408): one transaction that applies to
   * every named book or to none — an unknown book id fails the whole
   * batch. `set` replaces, `add` appends; every field a book's batch
   * touches is locked on it.
   */
  batchEdit(request: AudiobookBatchEditRequest): Promise<AudiobookCountResponse>;
  /**
   * Rename an author (#408). Renaming to a name that already exists
   * merges the two: every book link moves to the row that keeps the name,
   * and the row that gave its name up goes. The renamed books lock their
   * authors, the way an edit does.
   */
  renameAuthor(authorId: string, rename: AudiobookRenameRequest): Promise<AudiobookEntityDto>;
  /** Remove an author: the links go with the row, the books lock their authors. */
  deleteAuthor(authorId: string): Promise<void>;
  /** Rename a narrator; merging works as for authors (#408). */
  renameNarrator(narratorId: string, rename: AudiobookRenameRequest): Promise<AudiobookEntityDto>;
  /** Remove a narrator: the links go with the row, the books lock their narrators. */
  deleteNarrator(narratorId: string): Promise<void>;
  /**
   * Rename a series; merging works as for authors (#408). A book that
   * belongs to both rows keeps the row that survives, at its sequence —
   * series links carry no position, so there is no order to merge.
   */
  renameSeries(seriesId: string, rename: AudiobookRenameRequest): Promise<AudiobookEntityDto>;
  /** Remove a series: the links go with the row, the books lock their series. */
  deleteSeries(seriesId: string): Promise<void>;
  /** Rename a tag across the library; a book that carries both values merges them. */
  renameTags(from: string, to: string): Promise<AudiobookCountResponse>;
  /** Remove a tag from every book that carries it. */
  removeTag(value: string): Promise<AudiobookCountResponse>;
  /** Rename a genre across the library; a book that carries both values merges them. */
  renameGenres(from: string, to: string): Promise<AudiobookCountResponse>;
  /** Remove a genre from every book that carries it. */
  removeGenre(value: string): Promise<AudiobookCountResponse>;
}

/** The row as the API answers it; the DTO's shapes, no parse in the hot path. */
function toBookDto(row: AudiobookRow): AudiobookDto {
  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    description: row.description,
    publisher: row.publisher,
    publishDate: row.publishDate,
    publishPrecision: row.publishPrecision,
    language: row.language,
    asin: row.asin,
    isbn: row.isbn,
    explicit: row.explicit,
    abridged: row.abridged,
    genres: row.genres,
    tags: row.tags,
    durationMs: row.durationMs,
    path: row.path,
    monitored: row.monitored,
    missingSince: row.missingSince === null ? null : row.missingSince.toISOString(),
    lockedFields: row.lockedFields,
    createdAt: row.createdAt.toISOString(),
  };
}

function toEntityDto(row: {
  id: string;
  name: string;
  sortName: string | null;
  createdAt: Date;
}): AudiobookEntityDto {
  return {
    id: row.id,
    name: row.name,
    sortName: row.sortName,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The lock list with `fields` added, the book's own locks first and the
 * new ones behind; null when the book already carries every one, so the
 * caller skips the write.
 */
function withLocks(current: readonly string[], fields: readonly string[]): string[] | null {
  const next = [...current];
  let changed = false;
  for (const field of fields) {
    if (!next.includes(field)) {
      next.push(field);
      changed = true;
    }
  }
  return changed ? next : null;
}

/** The list with `values` appended, without a repeat (#408's `add`). */
function appendMissing(current: readonly string[], values: readonly string[]): string[] {
  const next = [...current];
  for (const value of values) {
    if (!next.includes(value)) next.push(value);
  }
  return next;
}

/** Two lists of the same strings in the same order, or not at all. */
function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const entries = b[Symbol.iterator]();
  return a.every((value) => {
    const next = entries.next();
    return !next.done && next.value === value;
  });
}

/** Series entries without a repeat name, the first spelling keeping its sequence. */
function dedupeSeries(entries: ReadonlyArray<{ name: string; sequence?: string | null }>): SeriesEntry[] {
  const seen = new Set<string>();
  const deduped: SeriesEntry[] = [];
  for (const { name, sequence } of entries) {
    if (seen.has(name)) continue;
    seen.add(name);
    deduped.push({ name, sequence: sequence ?? null });
  }
  return deduped;
}

/** The series entries with the ones whose name is new appended (#408's `add`). */
function appendSeriesEntries(current: readonly SeriesEntry[], added: readonly SeriesEntry[]): SeriesEntry[] {
  const names = new Set(current.map(({ name }) => name));
  const next = [...current];
  for (const entry of added) {
    if (names.has(entry.name)) continue;
    names.add(entry.name);
    next.push(entry);
  }
  return next;
}

/**
 * The book, read with its row held (#408 review): an edit reads the book
 * first and writes later, and without the row another writer — an edit, a
 * lock, a running scan — can land between the two, so the locks computed
 * from what was read are the ones that land. Every transaction that
 * writes a book reads it here.
 */
async function loadBook(tx: Transaction, bookId: string): Promise<AudiobookRow> {
  const [book] = await tx
    .select()
    .from(schema.audiobooks)
    .where(eq(schema.audiobooks.id, bookId))
    .limit(1)
    .for('update');
  if (book === undefined) throw new ManagementError(404, 'book_not_found');
  return book;
}

/** Locks `lockField` on books; the fold must not rewrite what a hand changed. */
async function lockBooks(
  tx: Transaction,
  bookIds: readonly string[],
  lockField: AudiobookLockableField,
): Promise<void> {
  if (bookIds.length === 0) return;
  // The rows are read in one fixed order — by id (#408 review): a rename
  // and a batch that share a book take the locks in the same order, and
  // two batches cannot block each other.
  const books = await tx
    .select({ id: schema.audiobooks.id, lockedFields: schema.audiobooks.lockedFields })
    .from(schema.audiobooks)
    .where(inArray(schema.audiobooks.id, bookIds))
    .orderBy(asc(schema.audiobooks.id))
    .for('update');
  for (const book of books) {
    const lockedFields = withLocks(book.lockedFields, [lockField]);
    if (lockedFields === null) continue;
    await tx
      .update(schema.audiobooks)
      .set({ lockedFields })
      .where(eq(schema.audiobooks.id, book.id));
  }
}

/** The book's author or narrator credits, in the order the links carry them. */
async function currentCreditNames(
  tx: Transaction,
  bookId: string,
  kind: 'authors' | 'narrators',
): Promise<string[]> {
  if (kind === 'authors') {
    const rows = await tx
      .select({ name: schema.audiobookAuthors.name })
      .from(schema.audiobookBookAuthors)
      .innerJoin(
        schema.audiobookAuthors,
        eq(schema.audiobookBookAuthors.authorId, schema.audiobookAuthors.id),
      )
      .where(eq(schema.audiobookBookAuthors.bookId, bookId))
      .orderBy(asc(schema.audiobookBookAuthors.position));
    return rows.map(({ name }) => name);
  }
  const rows = await tx
    .select({ name: schema.audiobookNarrators.name })
    .from(schema.audiobookBookNarrators)
    .innerJoin(
      schema.audiobookNarrators,
      eq(schema.audiobookBookNarrators.narratorId, schema.audiobookNarrators.id),
    )
    .where(eq(schema.audiobookBookNarrators.bookId, bookId))
    .orderBy(asc(schema.audiobookBookNarrators.position));
  return rows.map(({ name }) => name);
}

/** The book's series, with their sequences (#408's credit lists). */
async function currentSeriesEntries(tx: Transaction, bookId: string): Promise<SeriesEntry[]> {
  const rows = await tx
    .select({ name: schema.audiobookSeries.name, sequence: schema.audiobookBookSeries.sequence })
    .from(schema.audiobookBookSeries)
    .innerJoin(schema.audiobookSeries, eq(schema.audiobookBookSeries.seriesId, schema.audiobookSeries.id))
    .where(eq(schema.audiobookBookSeries.bookId, bookId))
    .orderBy(asc(schema.audiobookSeries.name));
  return rows;
}

/**
 * Replaces one book's author or narrator credits: the links go and the
 * list lands at the positions it carries, first is 1 (#404). The names go
 * through the scan's resolver, so an edit and a scan agree on who is who.
 */
async function replaceCredits(
  tx: Transaction,
  bookId: string,
  kind: 'authors' | 'narrators',
  names: readonly string[],
): Promise<void> {
  if (kind === 'authors') {
    await tx.delete(schema.audiobookBookAuthors).where(eq(schema.audiobookBookAuthors.bookId, bookId));
    if (names.length === 0) return;
    const values: Array<{ bookId: string; authorId: string; position: number }> = [];
    for (const [index, name] of names.entries()) {
      values.push({ bookId, authorId: await findOrCreateAuthor(tx, name), position: index + 1 });
    }
    await tx.insert(schema.audiobookBookAuthors).values(values);
    return;
  }
  await tx.delete(schema.audiobookBookNarrators).where(eq(schema.audiobookBookNarrators.bookId, bookId));
  if (names.length === 0) return;
  const values: Array<{ bookId: string; narratorId: string; position: number }> = [];
  for (const [index, name] of names.entries()) {
    values.push({ bookId, narratorId: await findOrCreateNarrator(tx, name), position: index + 1 });
  }
  await tx.insert(schema.audiobookBookNarrators).values(values);
}

/** Replaces one book's series, at the sequences the list carries (#408). */
async function replaceSeries(
  tx: Transaction,
  bookId: string,
  entries: readonly SeriesEntry[],
): Promise<void> {
  await tx.delete(schema.audiobookBookSeries).where(eq(schema.audiobookBookSeries.bookId, bookId));
  if (entries.length === 0) return;
  const values: Array<{ bookId: string; seriesId: string; sequence: string | null }> = [];
  for (const { name, sequence } of entries) {
    values.push({ bookId, seriesId: await findOrCreateSeries(tx, name), sequence });
  }
  await tx.insert(schema.audiobookBookSeries).values(values);
}

/**
 * The books an author, narrator or series row is linked to — the books a
 * rename, a merge or a removal touches, and the books whose lock the
 * operation takes (#408).
 */
async function linkedBookIds(
  tx: Transaction,
  kind: 'authors' | 'narrators' | 'series',
  entityId: string,
): Promise<string[]> {
  if (kind === 'authors') {
    const rows = await tx
      .select({ bookId: schema.audiobookBookAuthors.bookId })
      .from(schema.audiobookBookAuthors)
      .where(eq(schema.audiobookBookAuthors.authorId, entityId));
    return rows.map(({ bookId }) => bookId);
  }
  if (kind === 'narrators') {
    const rows = await tx
      .select({ bookId: schema.audiobookBookNarrators.bookId })
      .from(schema.audiobookBookNarrators)
      .where(eq(schema.audiobookBookNarrators.narratorId, entityId));
    return rows.map(({ bookId }) => bookId);
  }
  const rows = await tx
    .select({ bookId: schema.audiobookBookSeries.bookId })
    .from(schema.audiobookBookSeries)
    .where(eq(schema.audiobookBookSeries.seriesId, entityId));
  return rows.map(({ bookId }) => bookId);
}

export function createAudiobookEditStore(db: MediarrDb): AudiobookEditStore {
  const {
    audiobooks,
    audiobookAuthors,
    audiobookNarrators,
    audiobookSeries,
    audiobookBookAuthors,
    audiobookBookNarrators,
    audiobookBookSeries,
    audiobookFiles,
  } = schema;

  /** Writes one book's columns, credits and locks from a `set` and an `add`. */
  async function applyChanges(
    tx: Transaction,
    book: AudiobookRow,
    set: AudiobookEditRequest,
    add: AudiobookBatchAdd,
  ): Promise<void> {
    const patch: Partial<AudiobookRow> = {};
    const locks: AudiobookLockableField[] = [];

    if (set.title !== undefined) {
      patch.title = set.title;
      locks.push('title');
    }
    if (set.subtitle !== undefined) {
      // An empty text stores as null, so that matching (#409) sees the
      // field as empty rather than as one with nothing in it (#408
      // review) — the same rule the publisher, language, ASIN and ISBN
      // below follow.
      patch.subtitle = set.subtitle === '' ? null : set.subtitle;
      locks.push('subtitle');
    }
    if (set.description !== undefined) {
      // A description that cleans to nothing stores as null, the way the
      // other empty fields do (#408 review): `<p></p>` says the book has
      // no description, not one that holds an empty text, and matching
      // (#409) sees the field as empty rather than as one with nothing
      // in it — the rule the subtitle, the publisher, the language, the
      // ASIN and the ISBN above follow.
      const cleaned =
        set.description === null ? null : sanitizeAudiobookDescription(set.description);
      patch.description = cleaned === null || cleaned === '' ? null : cleaned;
      locks.push('description');
    }
    if (set.publisher !== undefined) {
      patch.publisher = set.publisher === '' ? null : set.publisher;
      locks.push('publisher');
    }
    // The date and its precision are one value (#596): both land or stay
    // out together, and both lock together.
    if (set.publishDate !== undefined && set.publishPrecision !== undefined) {
      patch.publishDate = set.publishDate;
      patch.publishPrecision = set.publishPrecision;
      locks.push('publishDate', 'publishPrecision');
    }
    if (set.language !== undefined) {
      patch.language = set.language === '' ? null : set.language;
      locks.push('language');
    }
    if (set.asin !== undefined) {
      patch.asin = set.asin === null || set.asin === '' ? null : set.asin.toUpperCase();
      locks.push('asin');
    }
    if (set.isbn !== undefined) {
      patch.isbn = set.isbn === '' ? null : set.isbn;
      locks.push('isbn');
    }
    if (set.explicit !== undefined) {
      patch.explicit = set.explicit;
      locks.push('explicit');
    }
    if (set.abridged !== undefined) {
      patch.abridged = set.abridged;
      locks.push('abridged');
    }
    // A list the `set` names replaces; the `add` joins what is left of it,
    // the way it joins the stored list when no `set` is there (#408).
    if (set.genres !== undefined || add.genres !== undefined) {
      const stored = set.genres !== undefined ? dedupeNames(set.genres) : book.genres;
      const genres =
        add.genres !== undefined ? appendMissing(stored, dedupeNames(add.genres)) : stored;
      if (!sameList(book.genres, genres)) patch.genres = genres;
      locks.push('genres');
    }
    if (set.tags !== undefined || add.tags !== undefined) {
      const stored = set.tags !== undefined ? dedupeNames(set.tags) : book.tags;
      const tags = add.tags !== undefined ? appendMissing(stored, dedupeNames(add.tags)) : stored;
      if (!sameList(book.tags, tags)) patch.tags = tags;
      locks.push('tags');
    }
    if (Object.keys(patch).length > 0) {
      await tx.update(audiobooks).set(patch).where(eq(audiobooks.id, book.id));
    }

    if (set.authors !== undefined || add.authors !== undefined) {
      const base =
        set.authors !== undefined
          ? dedupeNames(set.authors)
          : await currentCreditNames(tx, book.id, 'authors');
      const names =
        add.authors !== undefined ? appendMissing(base, dedupeNames(add.authors)) : base;
      await replaceCredits(tx, book.id, 'authors', names);
      locks.push('authors');
    }
    if (set.narrators !== undefined || add.narrators !== undefined) {
      const base =
        set.narrators !== undefined
          ? dedupeNames(set.narrators)
          : await currentCreditNames(tx, book.id, 'narrators');
      const names =
        add.narrators !== undefined ? appendMissing(base, dedupeNames(add.narrators)) : base;
      await replaceCredits(tx, book.id, 'narrators', names);
      locks.push('narrators');
    }
    if (set.series !== undefined || add.series !== undefined) {
      const stored =
        set.series !== undefined ? dedupeSeries(set.series) : await currentSeriesEntries(tx, book.id);
      const series =
        add.series !== undefined ? appendSeriesEntries(stored, dedupeSeries(add.series)) : stored;
      await replaceSeries(tx, book.id, series);
      locks.push('series');
    }

    const lockedFields = withLocks(book.lockedFields, locks);
    if (lockedFields !== null) {
      await tx.update(audiobooks).set({ lockedFields }).where(eq(audiobooks.id, book.id));
    }
  }

  /** Renames a tag or a genre across the library (#408). */
  async function renameListValue(
    kind: 'tags' | 'genres',
    from: string,
    to: string,
  ): Promise<AudiobookCountResponse> {
    // Renaming a value to its own name changes nothing, and the swap
    // below would take the value off every book that carries it: both
    // names being equal makes the merge branch's filter remove the
    // value instead of renaming it, and the lock would go with it
    // (#408 review: {"from":"Fantasy","to":"Fantasy"} took "Fantasy"
    // off all the books that had it, locked). Answer zero, touch
    // nothing, lock nothing.
    if (from === to) return { updated: 0 };
    return db.transaction(async (tx) => {
      // The books are read in one fixed order — by id (#408 review),
      // the way a batch reads them — and held, so a concurrent edit
      // cannot land between the read and the write.
      const rows = await tx
        .select({
          id: audiobooks.id,
          tags: audiobooks.tags,
          genres: audiobooks.genres,
          lockedFields: audiobooks.lockedFields,
        })
        .from(audiobooks)
        .orderBy(asc(audiobooks.id))
        .for('update');
      let updated = 0;
      for (const row of rows) {
        const values = kind === 'tags' ? row.tags : row.genres;
        if (!values.includes(from)) continue;
        // A book that already carries the new value merges the two: the
        // old one goes and no repeat lands (#408).
        const renamed = values.includes(to)
          ? values.filter((value) => value !== from)
          : dedupeNames(values.map((value) => (value === from ? to : value)));
        const patch: Partial<AudiobookRow> = kind === 'tags' ? { tags: renamed } : { genres: renamed };
        const lockedFields = withLocks(row.lockedFields, [kind]);
        if (lockedFields !== null) patch.lockedFields = lockedFields;
        await tx.update(audiobooks).set(patch).where(eq(audiobooks.id, row.id));
        updated += 1;
      }
      return { updated };
    });
  }

  /** Removes a tag or a genre from every book that carries it (#408). */
  async function removeListValue(kind: 'tags' | 'genres', value: string): Promise<AudiobookCountResponse> {
    return db.transaction(async (tx) => {
      // The fixed order and the held rows, the way the rename reads them
      // (#408 review).
      const rows = await tx
        .select({
          id: audiobooks.id,
          tags: audiobooks.tags,
          genres: audiobooks.genres,
          lockedFields: audiobooks.lockedFields,
        })
        .from(audiobooks)
        .orderBy(asc(audiobooks.id))
        .for('update');
      let updated = 0;
      for (const row of rows) {
        const values = kind === 'tags' ? row.tags : row.genres;
        if (!values.includes(value)) continue;
        const patch: Partial<AudiobookRow> =
          kind === 'tags' ? { tags: values.filter((entry) => entry !== value) } : { genres: values.filter((entry) => entry !== value) };
        const lockedFields = withLocks(row.lockedFields, [kind]);
        if (lockedFields !== null) patch.lockedFields = lockedFields;
        await tx.update(audiobooks).set(patch).where(eq(audiobooks.id, row.id));
        updated += 1;
      }
      return { updated };
    });
  }

  return {
    async editBook(bookId, edit) {
      return db.transaction(async (tx) => {
        const book = await loadBook(tx, bookId);
        await applyChanges(tx, book, edit, {});
        return toBookDto(await loadBook(tx, bookId));
      });
    },

    async setLocks(bookId, lockedFields) {
      return db.transaction(async (tx) => {
        await loadBook(tx, bookId);
        await tx
          .update(audiobooks)
          .set({ lockedFields: [...new Set(lockedFields)] })
          .where(eq(audiobooks.id, bookId));
        return toBookDto(await loadBook(tx, bookId));
      });
    },

    async setPlayOrder(bookId, libraryFileIds) {
      return db.transaction(async (tx) => {
        const book = await loadBook(tx, bookId);
        const wanted = new Set(libraryFileIds);
        const rows = await tx
          .select({ libraryFileId: audiobookFiles.libraryFileId })
          .from(audiobookFiles)
          .where(and(eq(audiobookFiles.bookId, bookId), eq(audiobookFiles.role, 'audio')));
        // The list names every audio file of the book exactly once: a
        // repeat or a file left out would leave the book's order guessing
        // (#408). The files that do not play keep their null order.
        if (
          wanted.size !== libraryFileIds.length ||
          wanted.size !== rows.length ||
          rows.some(({ libraryFileId }) => !wanted.has(libraryFileId))
        ) {
          throw new ManagementError(400, 'invalid_play_order');
        }
        for (const [index, libraryFileId] of libraryFileIds.entries()) {
          await tx
            .update(audiobookFiles)
            .set({ playOrder: index + 1 })
            .where(
              and(
                eq(audiobookFiles.bookId, bookId),
                eq(audiobookFiles.libraryFileId, libraryFileId),
              ),
            );
        }
        const lockedFields = withLocks(book.lockedFields, ['playOrder']);
        if (lockedFields !== null) {
          await tx.update(audiobooks).set({ lockedFields }).where(eq(audiobooks.id, bookId));
        }
        return toBookDto(await loadBook(tx, bookId));
      });
    },

    async batchEdit(request) {
      const bookIds = [...new Set(request.bookIds)];
      return db.transaction(async (tx) => {
        // The books are read with their rows held, in one fixed order —
        // by id (#408 review): an edit reads the book and writes later,
        // and two batches that share a book take the rows in the same
        // order, so neither blocks the other nor lands between a read
        // and its write.
        const books = await tx
          .select()
          .from(audiobooks)
          .where(inArray(audiobooks.id, bookIds))
          .orderBy(asc(audiobooks.id))
          .for('update');
        // One transaction that applies to every named book or to none: an
        // unknown id fails the batch before anything is written (#408).
        if (books.length !== bookIds.length) {
          throw new ManagementError(404, 'book_not_found');
        }
        const set = request.set ?? {};
        const add = request.add ?? {};
        for (const book of books) {
          await applyChanges(tx, book, set, add);
        }
        return { updated: bookIds.length };
      });
    },

    async renameAuthor(authorId, rename) {
      return db.transaction(async (tx) => {
        const [source] = await tx
          .select()
          .from(audiobookAuthors)
          .where(eq(audiobookAuthors.id, authorId))
          .limit(1);
        if (source === undefined) throw new ManagementError(404, 'author_not_found');
        const bookIds = await linkedBookIds(tx, 'authors', authorId);

        if (source.name === rename.name) {
          // Renaming to the row's own name changes nothing but the sort
          // name, which no fold writes: no lock needed.
          if (rename.sortName !== undefined) {
            await tx
              .update(audiobookAuthors)
              .set({ sortName: rename.sortName })
              .where(eq(audiobookAuthors.id, authorId));
            return toEntityDto({ ...source, sortName: rename.sortName });
          }
          return toEntityDto(source);
        }

        const [target] = await tx
          .select()
          .from(audiobookAuthors)
          .where(and(eq(audiobookAuthors.name, rename.name), ne(audiobookAuthors.id, authorId)))
          .orderBy(asc(audiobookAuthors.createdAt), asc(audiobookAuthors.id))
          .limit(1);

        if (target !== undefined) {
          // The books are held before the links move (#408 review): the
          // batch and the edit read a book and write its credits with
          // the row held, so the rename takes the rows in the one order
          // — books first, links behind — or the two can block each
          // other, and a credit edit landing between the read and the
          // write is lost when the merge re-points the links.
          await lockBooks(tx, bookIds, 'authors');
          // The merge (#408): every book link moves to the row that keeps
          // the name. A book that carried both rows keeps the target's
          // link at the earlier of the two positions; the rest are
          // re-pointed, position and all.
          for (const bookId of bookIds) {
            const [sourceLink] = await tx
              .select()
              .from(audiobookBookAuthors)
              .where(
                and(
                  eq(audiobookBookAuthors.bookId, bookId),
                  eq(audiobookBookAuthors.authorId, authorId),
                ),
              )
              .limit(1);
            if (sourceLink === undefined) continue;
            const [targetLink] = await tx
              .select()
              .from(audiobookBookAuthors)
              .where(
                and(
                  eq(audiobookBookAuthors.bookId, bookId),
                  eq(audiobookBookAuthors.authorId, target.id),
                ),
              )
              .limit(1);
            if (targetLink === undefined) {
              await tx
                .update(audiobookBookAuthors)
                .set({ authorId: target.id })
                .where(
                  and(
                    eq(audiobookBookAuthors.bookId, bookId),
                    eq(audiobookBookAuthors.authorId, authorId),
                  ),
                );
              continue;
            }
            // The merged link keeps the earlier position, and the
            // position only one of the two rows carries survives the
            // merge — the way the series sequence does (#408 review): a
            // book credited the renaming row at a position and the
            // keeping row unpositioned keeps the position, and the
            // credit does not slide to the end of the list.
            const position =
              sourceLink.position !== null && targetLink.position !== null
                ? Math.min(sourceLink.position, targetLink.position)
                : (sourceLink.position ?? targetLink.position);
            if (position !== targetLink.position) {
              await tx
                .update(audiobookBookAuthors)
                .set({ position })
                .where(
                  and(
                    eq(audiobookBookAuthors.bookId, bookId),
                    eq(audiobookBookAuthors.authorId, target.id),
                  ),
                );
            }
            await tx
              .delete(audiobookBookAuthors)
              .where(
                and(
                  eq(audiobookBookAuthors.bookId, bookId),
                  eq(audiobookBookAuthors.authorId, authorId),
                ),
              );
          }
          await tx.delete(audiobookAuthors).where(eq(audiobookAuthors.id, authorId));
          return toEntityDto(target);
        }

        // A null sort name clears the stored one — the schema says null
        // clears it, and `??` kept the old name behind a null (#408
        // review); an absent one keeps it. The narrator and series renames
        // follow the same rule. The books are held before the row is
        // renamed, the way the merge holds them, so the rename and a
        // batch of the same books take the rows in one order.
        await lockBooks(tx, bookIds, 'authors');
        const sortName = rename.sortName !== undefined ? rename.sortName : source.sortName;
        await tx
          .update(audiobookAuthors)
          .set({ name: rename.name, sortName })
          .where(eq(audiobookAuthors.id, authorId));
        return toEntityDto({ ...source, name: rename.name, sortName });
      });
    },

    async deleteAuthor(authorId) {
      await db.transaction(async (tx) => {
        const [source] = await tx
          .select({ id: audiobookAuthors.id })
          .from(audiobookAuthors)
          .where(eq(audiobookAuthors.id, authorId))
          .limit(1);
        if (source === undefined) throw new ManagementError(404, 'author_not_found');
        const bookIds = await linkedBookIds(tx, 'authors', authorId);
        // The books lock the field before the row goes: the fold still
        // carries the name from the folder, and without the lock the next
        // scan would credit the author again (#408). The links go with the
        // row, by the schema's cascade.
        await lockBooks(tx, bookIds, 'authors');
        await tx.delete(audiobookAuthors).where(eq(audiobookAuthors.id, authorId));
      });
    },

    async renameNarrator(narratorId, rename) {
      return db.transaction(async (tx) => {
        const [source] = await tx
          .select()
          .from(audiobookNarrators)
          .where(eq(audiobookNarrators.id, narratorId))
          .limit(1);
        if (source === undefined) throw new ManagementError(404, 'narrator_not_found');
        const bookIds = await linkedBookIds(tx, 'narrators', narratorId);

        if (source.name === rename.name) {
          if (rename.sortName !== undefined) {
            await tx
              .update(audiobookNarrators)
              .set({ sortName: rename.sortName })
              .where(eq(audiobookNarrators.id, narratorId));
            return toEntityDto({ ...source, sortName: rename.sortName });
          }
          return toEntityDto(source);
        }

        const [target] = await tx
          .select()
          .from(audiobookNarrators)
          .where(and(eq(audiobookNarrators.name, rename.name), ne(audiobookNarrators.id, narratorId)))
          .orderBy(asc(audiobookNarrators.createdAt), asc(audiobookNarrators.id))
          .limit(1);

        if (target !== undefined) {
          // The books are held before the links move, the way the author
          // merge holds them (#408 review): books first, links behind,
          // the one order every credit writer takes.
          await lockBooks(tx, bookIds, 'narrators');
          for (const bookId of bookIds) {
            const [sourceLink] = await tx
              .select()
              .from(audiobookBookNarrators)
              .where(
                and(
                  eq(audiobookBookNarrators.bookId, bookId),
                  eq(audiobookBookNarrators.narratorId, narratorId),
                ),
              )
              .limit(1);
            if (sourceLink === undefined) continue;
            const [targetLink] = await tx
              .select()
              .from(audiobookBookNarrators)
              .where(
                and(
                  eq(audiobookBookNarrators.bookId, bookId),
                  eq(audiobookBookNarrators.narratorId, target.id),
                ),
              )
              .limit(1);
            if (targetLink === undefined) {
              await tx
                .update(audiobookBookNarrators)
                .set({ narratorId: target.id })
                .where(
                  and(
                    eq(audiobookBookNarrators.bookId, bookId),
                    eq(audiobookBookNarrators.narratorId, narratorId),
                  ),
                );
              continue;
            }
            // The carried position survives the merge, the way the
            // author merge keeps it (#408 review).
            const position =
              sourceLink.position !== null && targetLink.position !== null
                ? Math.min(sourceLink.position, targetLink.position)
                : (sourceLink.position ?? targetLink.position);
            if (position !== targetLink.position) {
              await tx
                .update(audiobookBookNarrators)
                .set({ position })
                .where(
                  and(
                    eq(audiobookBookNarrators.bookId, bookId),
                    eq(audiobookBookNarrators.narratorId, target.id),
                  ),
                );
            }
            await tx
              .delete(audiobookBookNarrators)
              .where(
                and(
                  eq(audiobookBookNarrators.bookId, bookId),
                  eq(audiobookBookNarrators.narratorId, narratorId),
                ),
              );
          }
          await tx.delete(audiobookNarrators).where(eq(audiobookNarrators.id, narratorId));
          return toEntityDto(target);
        }

        const sortName = rename.sortName !== undefined ? rename.sortName : source.sortName;
        await lockBooks(tx, bookIds, 'narrators');
        await tx
          .update(audiobookNarrators)
          .set({ name: rename.name, sortName })
          .where(eq(audiobookNarrators.id, narratorId));
        return toEntityDto({ ...source, name: rename.name, sortName });
      });
    },

    async deleteNarrator(narratorId) {
      await db.transaction(async (tx) => {
        const [source] = await tx
          .select({ id: audiobookNarrators.id })
          .from(audiobookNarrators)
          .where(eq(audiobookNarrators.id, narratorId))
          .limit(1);
        if (source === undefined) throw new ManagementError(404, 'narrator_not_found');
        const bookIds = await linkedBookIds(tx, 'narrators', narratorId);
        await lockBooks(tx, bookIds, 'narrators');
        await tx.delete(audiobookNarrators).where(eq(audiobookNarrators.id, narratorId));
      });
    },

    async renameSeries(seriesId, rename) {
      return db.transaction(async (tx) => {
        const [source] = await tx
          .select()
          .from(audiobookSeries)
          .where(eq(audiobookSeries.id, seriesId))
          .limit(1);
        if (source === undefined) throw new ManagementError(404, 'series_not_found');
        const bookIds = await linkedBookIds(tx, 'series', seriesId);

        if (source.name === rename.name) {
          if (rename.sortName !== undefined) {
            await tx
              .update(audiobookSeries)
              .set({ sortName: rename.sortName })
              .where(eq(audiobookSeries.id, seriesId));
            return toEntityDto({ ...source, sortName: rename.sortName });
          }
          return toEntityDto(source);
        }

        const [target] = await tx
          .select()
          .from(audiobookSeries)
          .where(and(eq(audiobookSeries.name, rename.name), ne(audiobookSeries.id, seriesId)))
          .orderBy(asc(audiobookSeries.createdAt), asc(audiobookSeries.id))
          .limit(1);

        if (target !== undefined) {
          // The books are held before the links move, the way the author
          // merge holds them (#408 review): books first, links behind,
          // the one order every credit writer takes.
          await lockBooks(tx, bookIds, 'series');
          // The merge: series links carry no position, so a book that
          // belongs to both rows keeps the surviving row's link and its
          // sequence; the rest are re-pointed (#408).
          for (const bookId of bookIds) {
            const [sourceLink] = await tx
              .select()
              .from(audiobookBookSeries)
              .where(
                and(
                  eq(audiobookBookSeries.bookId, bookId),
                  eq(audiobookBookSeries.seriesId, seriesId),
                ),
              )
              .limit(1);
            if (sourceLink === undefined) continue;
            const [targetLink] = await tx
              .select()
              .from(audiobookBookSeries)
              .where(
                and(
                  eq(audiobookBookSeries.bookId, bookId),
                  eq(audiobookBookSeries.seriesId, target.id),
                ),
              )
              .limit(1);
            if (targetLink === undefined) {
              await tx
                .update(audiobookBookSeries)
                .set({ seriesId: target.id })
                .where(
                  and(
                    eq(audiobookBookSeries.bookId, bookId),
                    eq(audiobookBookSeries.seriesId, seriesId),
                  ),
                );
              continue;
            }
            // The sequence survives the merge when the row that gives its
            // name up is the one carrying it (#408 review): a book that
            // belonged to "Saga" #3 and "The Saga" without a number ended
            // the merge with no number. The surviving row's link stays,
            // at the sequence that exists.
            if (targetLink.sequence === null && sourceLink.sequence !== null) {
              await tx
                .update(audiobookBookSeries)
                .set({ sequence: sourceLink.sequence })
                .where(
                  and(
                    eq(audiobookBookSeries.bookId, bookId),
                    eq(audiobookBookSeries.seriesId, target.id),
                  ),
                );
            }
            await tx
              .delete(audiobookBookSeries)
              .where(
                and(
                  eq(audiobookBookSeries.bookId, bookId),
                  eq(audiobookBookSeries.seriesId, seriesId),
                ),
              );
          }
          await tx.delete(audiobookSeries).where(eq(audiobookSeries.id, seriesId));
          return toEntityDto(target);
        }

        const sortName = rename.sortName !== undefined ? rename.sortName : source.sortName;
        await lockBooks(tx, bookIds, 'series');
        await tx
          .update(audiobookSeries)
          .set({ name: rename.name, sortName })
          .where(eq(audiobookSeries.id, seriesId));
        return toEntityDto({ ...source, name: rename.name, sortName });
      });
    },

    async deleteSeries(seriesId) {
      await db.transaction(async (tx) => {
        const [source] = await tx
          .select({ id: audiobookSeries.id })
          .from(audiobookSeries)
          .where(eq(audiobookSeries.id, seriesId))
          .limit(1);
        if (source === undefined) throw new ManagementError(404, 'series_not_found');
        const bookIds = await linkedBookIds(tx, 'series', seriesId);
        await lockBooks(tx, bookIds, 'series');
        await tx.delete(audiobookSeries).where(eq(audiobookSeries.id, seriesId));
      });
    },

    async renameTags(from, to) {
      return renameListValue('tags', from, to);
    },

    async removeTag(value) {
      return removeListValue('tags', value);
    },

    async renameGenres(from, to) {
      return renameListValue('genres', from, to);
    },

    async removeGenre(value) {
      return removeListValue('genres', value);
    },
  };
}