import { and, asc, count, desc, eq, exists, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { artworkSource, artworkVersion, containsText, escapeLikePattern, onPage, schema, type MediarrDb } from '@mediarr/db';
import {
  artworkUrl,
  AUDIOBOOK_CHAPTER_SOURCE,
  type AudiobookAuthorDetailDto,
  type AudiobookAuthorDto,
  type AudiobookChapterDto,
  type AudiobookChapterSource,
  type AudiobookCreditDto,
  type AudiobookDetailDto,
  type AudiobookDto,
  type AudiobookFileDto,
  type AudiobookFilterValuesDto,
  type AudiobookListBookDto,
  type AudiobookListQuery,
  type AudiobookNarratorDetailDto,
  type AudiobookNarratorDto,
  type AudiobookSeriesCreditDto,
  type AudiobookSeriesDetailDto,
  type AudiobookSeriesDto,
  type ListQuery,
} from '@mediarr/shared';
import { audiobookHasFile } from './has-file.js';
import {
  audiobookListenedAt,
  audiobookProgress,
  audiobookProgressPart,
  type AudiobookListener,
} from './listening.js';

/**
 * Persistence + serialization surface the audiobooks module's reads need —
 * the browse, search and filter API of the library page (#411), the
 * audiobooks counterpart of the books library store (#46). Filters and
 * paging run in SQL, and every order ends in the book's id, so paging never
 * repeats or skips a book. The get* names are load-bearing: CodeQL's
 * js/missing-rate-limiting flags route handlers that call functions without
 * a get/set prefix — don't rename without checking the query.
 */

/** A book row in full AUDIOBOOK_DTO shape (#411 library views). */
export interface AudiobookLibraryRow {
  id: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  publisher: string | null;
  publishDate: string | null;
  publishPrecision: string | null;
  language: string | null;
  asin: string | null;
  isbn: string | null;
  explicit: boolean;
  abridged: boolean;
  genres: string[];
  tags: string[];
  durationMs: number | null;
  path: string | null;
  monitored: boolean;
  missingSince: Date | null;
  lockedFields: string[];
  createdAt: Date;
  /** The version of the cover Mediarr keeps (#410, #644); null when none. */
  coverVersion: string | null;
}

/** An author, narrator or series row — the three share this shape (#403). */
export interface AudiobookNameRow {
  id: string;
  name: string;
  sortName: string | null;
  createdAt: Date;
}

/** An author row: the name shape plus the version of their image (#410). */
export interface AudiobookAuthorRow extends AudiobookNameRow {
  coverVersion: string | null;
}

/** A file row in full AUDIOBOOK_FILE_DTO shape (#411). */
export interface AudiobookFileRow {
  id: string;
  bookId: string;
  libraryFileId: string;
  role: AudiobookFileDto['role'];
  discNumber: number | null;
  trackNumber: number | null;
  playOrder: number | null;
}

/** A chapter row in full AUDIOBOOK_CHAPTER_DTO shape (#411). */
export interface AudiobookChapterRow {
  id: string;
  bookId: string;
  chapterOrder: number;
  startMs: number;
  endMs: number;
  title: string | null;
  source: string | null;
}

export interface AudiobookLibraryStore {
  /**
   * The book list of the library page (#411): `q` searches titles, authors,
   * narrators, series, tags and genres; the filters combine; the order ends
   * in the book's id, so pages never overlap. Every book carries the
   * credits of its page — the authors and the series with their sequences —
   * read in one query per page, and no folder path (#411 review). What the
   * query asks about progress is about the listener (#417).
   */
  getBooks(
    query: AudiobookListQuery,
    listener?: AudiobookListener,
  ): Promise<AudiobookListBookDto[]>;
  /** How many books the query's filters and search find across all pages. */
  getBookCount(query: AudiobookListQuery, listener?: AudiobookListener): Promise<number>;
  /**
   * One book with everything its detail shows (#411): the names in credit
   * order, the series, the files in play order and the chapters in book
   * order; null when the book is absent.
   */
  getBook(bookId: string): Promise<AudiobookDetailDto | null>;
  /**
   * Every author with at least one book, name order — the author list
   * (#411). A search looks at the name. A name no book links to is out
   * (#411 review): an edit that changes a credit leaves the old name
   * behind, and the lists answer what the library holds.
   */
  getAuthors(query: ListQuery): Promise<AudiobookAuthorDto[]>;
  /** How many authors getAuthors finds across all pages. */
  getAuthorCount(q?: string): Promise<number>;
  /**
   * One author with their books (#411 detail); null when the author is
   * absent. The books answer the query's search and page in title order —
   * the list endpoint with an authorId filter is the one with the filters.
   */
  getAuthorWithBooks(authorId: string, query: ListQuery): Promise<AudiobookAuthorDetailDto | null>;
  /** Every narrator with at least one book, name order — the narrator list (#411, the author list's rule). */
  getNarrators(query: ListQuery): Promise<AudiobookNarratorDto[]>;
  /** How many narrators getNarrators finds across all pages. */
  getNarratorCount(q?: string): Promise<number>;
  /** One narrator with the books they read (#411 detail), like getAuthorWithBooks. */
  getNarratorWithBooks(
    narratorId: string,
    query: ListQuery,
  ): Promise<AudiobookNarratorDetailDto | null>;
  /** Every series with at least one book, name order — the series list (#411, the author list's rule). */
  getSeries(query: ListQuery): Promise<AudiobookSeriesDto[]>;
  /** How many series getSeries finds across all pages. */
  getSeriesCount(q?: string): Promise<number>;
  /**
   * One series with its books (#411 detail), in sequence order: the numeric
   * sequences first (2 before 10, 0.5 before 1), the unnumbered last.
   */
  getSeriesWithBooks(seriesId: string, query: ListQuery): Promise<AudiobookSeriesDetailDto | null>;
  /** The filter values the library page offers (#411): what the library holds. */
  getFilterValues(): Promise<AudiobookFilterValuesDto>;
  /**
   * The newest books (#411, for the Home row): "added" is when Mediarr
   * first saw the book — the scan creates the book when it first finds its
   * folder — and only books with a file (#638's rule) are in the library.
   * The books carry their page's credits and no folder path, like getBooks.
   */
  getRecentlyAdded(query: ListQuery): Promise<{ books: AudiobookListBookDto[]; total: number }>;
}

/**
 * The book's fields every answer carries — the folder path aside, which the
 * detail adds and the lists leave out (#411 review). One source, so a field
 * added to the book lands in both answers.
 */
function bookFields(row: AudiobookLibraryRow): Omit<AudiobookDto, 'path'> {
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
    monitored: row.monitored,
    missingSince: row.missingSince?.toISOString() ?? null,
    lockedFields: row.lockedFields,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toAudiobookDto(row: AudiobookLibraryRow): AudiobookDto {
  return { ...bookFields(row), path: row.path };
}

/** The cover that Mediarr keeps of a book (#410, #644), the books module's rule. */
const coverOf = (bookId: string, version: string | null) =>
  artworkUrl('audiobook', bookId, 'cover', version);

/** The image that Mediarr keeps of an author (#410, #644). */
const authorImageOf = (authorId: string, version: string | null) =>
  artworkUrl('audiobookAuthor', authorId, 'cover', version);

/** The credits a book's lists carry, folded in by toAudiobookListDto (#411 review). */
export interface AudiobookBookCredits {
  /** The book's authors in credit order; empty when it credits none. */
  authors: AudiobookCreditDto[];
  /** The book's series with the sequence each holds; empty when it belongs to none. */
  series: AudiobookSeriesCreditDto[];
}

/**
 * A book as a list carries it (#411 review): the book without its folder
 * path — the acceptance point keeps paths out of every list answer — with
 * the page's credits folded in. The book detail keeps the path and answers
 * the full names (toAudiobookDto).
 */
export function toAudiobookListDto(
  row: AudiobookLibraryRow,
  credits: AudiobookBookCredits,
): AudiobookListBookDto {
  return {
    ...bookFields(row),
    authors: credits.authors,
    series: credits.series,
    coverUrl: coverOf(row.id, row.coverVersion),
  };
}

/**
 * A series a book belongs to, with the sequence the book holds in it
 * (#411 review): the credit shape both the book detail's series and the
 * book lists answer.
 */
export function toAudiobookSeriesCreditDto(
  row: AudiobookNameRow & { sequence: string | null },
): AudiobookSeriesCreditDto {
  return { id: row.id, name: row.name, sequence: row.sequence };
}

export function toAudiobookAuthorDto(row: AudiobookAuthorRow): AudiobookAuthorDto {
  return {
    id: row.id,
    name: row.name,
    sortName: row.sortName,
    createdAt: row.createdAt.toISOString(),
    coverUrl: authorImageOf(row.id, row.coverVersion),
  };
}

export function toAudiobookNarratorDto(row: AudiobookNameRow): AudiobookNarratorDto {
  return {
    id: row.id,
    name: row.name,
    sortName: row.sortName,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toAudiobookSeriesDto(row: AudiobookNameRow): AudiobookSeriesDto {
  return {
    id: row.id,
    name: row.name,
    sortName: row.sortName,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toAudiobookFileDto(row: AudiobookFileRow): AudiobookFileDto {
  return {
    id: row.id,
    bookId: row.bookId,
    libraryFileId: row.libraryFileId,
    role: row.role,
    discNumber: row.discNumber,
    trackNumber: row.trackNumber,
    playOrder: row.playOrder,
  };
}

/**
 * The chapter source column is free text in the database; the DTO answers
 * only the AUDIOBOOK_CHAPTER_SOURCE vocabulary. A value outside the
 * vocabulary — a chapter written before it landed, or a hand-written one
 * (#423) — is reported as null, never guessed: the books store's rule for
 * its quality slot (#36), which the DTO shares.
 */
export function parseAudiobookChapterSourceOrNull(
  value: string | null,
): AudiobookChapterSource | null {
  if (value === null) return null;
  const parsed = AUDIOBOOK_CHAPTER_SOURCE.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function toAudiobookChapterDto(row: AudiobookChapterRow): AudiobookChapterDto {
  return {
    id: row.id,
    bookId: row.bookId,
    order: row.chapterOrder,
    startMs: row.startMs,
    endMs: row.endMs,
    title: row.title,
    source: parseAudiobookChapterSourceOrNull(row.source),
  };
}

const { audiobooks, audiobookAuthors, audiobookNarrators, audiobookSeries } = schema;
const {
  audiobookBookAuthors,
  audiobookBookNarrators,
  audiobookBookSeries,
  audiobookFiles,
  audiobookChapters,
  libraryFiles,
} = schema;

const BOOK_COLUMNS = {
  id: audiobooks.id,
  title: audiobooks.title,
  subtitle: audiobooks.subtitle,
  description: audiobooks.description,
  publisher: audiobooks.publisher,
  publishDate: audiobooks.publishDate,
  publishPrecision: audiobooks.publishPrecision,
  language: audiobooks.language,
  asin: audiobooks.asin,
  isbn: audiobooks.isbn,
  explicit: audiobooks.explicit,
  abridged: audiobooks.abridged,
  genres: audiobooks.genres,
  tags: audiobooks.tags,
  durationMs: audiobooks.durationMs,
  path: audiobooks.path,
  monitored: audiobooks.monitored,
  missingSince: audiobooks.missingSince,
  lockedFields: audiobooks.lockedFields,
  createdAt: audiobooks.createdAt,
  // The cover the library answers with (#410, #644) — the books module's
  // rule (#46): the address comes with the row, never a request per tile.
  coverVersion: artworkVersion('audiobook', 'cover'),
} as const;

const AUTHOR_COLUMNS = {
  id: audiobookAuthors.id,
  name: audiobookAuthors.name,
  sortName: audiobookAuthors.sortName,
  createdAt: audiobookAuthors.createdAt,
  // The author's image, the way the book's cover comes with it (#410).
  coverVersion: artworkVersion('audiobookAuthor', 'cover'),
} as const;

const NARRATOR_COLUMNS = {
  id: audiobookNarrators.id,
  name: audiobookNarrators.name,
  sortName: audiobookNarrators.sortName,
  createdAt: audiobookNarrators.createdAt,
} as const;

const SERIES_COLUMNS = {
  id: audiobookSeries.id,
  name: audiobookSeries.name,
  sortName: audiobookSeries.sortName,
  createdAt: audiobookSeries.createdAt,
} as const;

/**
 * The book's first credit's name, in credit order then the name (#404's
 * position rule): the author sort orders by it. Books without an author
 * answer null and sort last.
 */
const firstAuthorName = sql<string | null>`(
  select coalesce(credit.sort_name, credit.name)
  from audiobook_book_authors link
  join audiobook_authors credit on credit.id = link.author_id
  where link.book_id = ${audiobooks.id}
  order by link.position nulls last, credit.name
  limit 1
)`;

/**
 * The total size of the book's files in bytes; null when it has none, so it
 * sorts last. Only ever an ORDER BY expression, never a selected column.
 * Gone files are out of it (#411 review, #639's rule): a file the scanner
 * marked gone is no file, and its size would sort a book that has nothing
 * on disk above one that does.
 */
const totalFileSize = sql<number | null>`(
  select sum(stored.size)
  from audiobook_files file
  join library_files stored on stored.id = file.library_file_id
  where file.book_id = ${audiobooks.id} and stored.gone_at is null
)`;

/**
 * The book's publish year, for the decade filter (#411): null when the book
 * has no publish date, and the compare built on it then answers null — the
 * book is out, like every other date-less book.
 */
const publishYear = sql<number | null>`extract(year from ${audiobooks.publishDate})`;

/**
 * The book's series sequence as a number, for the series sort (#411): only
 * the fully numeric sequences count ("2", "0.5"), so 2 comes before 10 and
 * 0.5 before 1; a range ("1-3") or a text sequence is unnumbered and sorts
 * last, like no link at all. Scoped to one series when the query filters by
 * it — that is the series page's own order.
 */
function seriesSequence(seriesId?: string): SQL {
  const scoped = seriesId === undefined ? sql`` : sql`and link.series_id = ${seriesId}`;
  return sql`(
    select min(case when link.sequence ~ '^[0-9]+(\\.[0-9]+)?$' then link.sequence::numeric end)
    from audiobook_book_series link
    where link.book_id = ${audiobooks.id} ${scoped}
  )`;
}

/** One of the three link tables, by which entity id its books carry. */
type EntityLink =
  | typeof audiobookBookAuthors
  | typeof audiobookBookNarrators
  | typeof audiobookBookSeries;

/** The credits of a book that credits no author and belongs to no series (#411 review). */
const NO_CREDITS: AudiobookBookCredits = { authors: [], series: [] };

/** The route asks for one whenever a query is about progress (#417). */
function known(listener: AudiobookListener | undefined): AudiobookListener {
  if (listener === undefined) throw new Error('a query about progress needs its listener');
  return listener;
}

export function createAudiobookLibraryStore(db: MediarrDb): AudiobookLibraryStore {
  /** The search text (#411): titles, subtitles, the linked names, tags and genres. */
  function bookSearch(q: string | undefined): SQL | undefined {
    if (q === undefined) return undefined;
    const pattern = `%${escapeLikePattern(q)}%`;
    return or(
      containsText(q, audiobooks.title, audiobooks.subtitle),
      sql<boolean>`${exists(
        db
          .select({ id: audiobookBookAuthors.bookId })
          .from(audiobookBookAuthors)
          .innerJoin(audiobookAuthors, eq(audiobookAuthors.id, audiobookBookAuthors.authorId))
          .where(
            and(
              eq(audiobookBookAuthors.bookId, audiobooks.id),
              ilike(audiobookAuthors.name, pattern),
            ),
          ),
      )}`,
      sql<boolean>`${exists(
        db
          .select({ id: audiobookBookNarrators.bookId })
          .from(audiobookBookNarrators)
          .innerJoin(audiobookNarrators, eq(audiobookNarrators.id, audiobookBookNarrators.narratorId))
          .where(
            and(
              eq(audiobookBookNarrators.bookId, audiobooks.id),
              ilike(audiobookNarrators.name, pattern),
            ),
          ),
      )}`,
      sql<boolean>`${exists(
        db
          .select({ id: audiobookBookSeries.bookId })
          .from(audiobookBookSeries)
          .innerJoin(audiobookSeries, eq(audiobookSeries.id, audiobookBookSeries.seriesId))
          .where(
            and(eq(audiobookBookSeries.bookId, audiobooks.id), ilike(audiobookSeries.name, pattern)),
          ),
      )}`,
      sql<boolean>`exists (select 1 from unnest(${audiobooks.tags}) tag where tag ilike ${pattern})`,
      sql<boolean>`exists (select 1 from unnest(${audiobooks.genres}) genre where genre ilike ${pattern})`,
    );
  }

  /** The filters combine: a book answers when it meets every one given (#411). */
  function bookFilters(query: AudiobookListQuery, listener?: AudiobookListener): SQL[] {
    const conditions: SQL[] = [];
    if (query.authorId !== undefined) {
      conditions.push(
        sql<boolean>`${exists(
          db
            .select({ id: audiobookBookAuthors.bookId })
            .from(audiobookBookAuthors)
            .where(
              and(
                eq(audiobookBookAuthors.bookId, audiobooks.id),
                eq(audiobookBookAuthors.authorId, query.authorId),
              ),
            ),
        )}`,
      );
    }
    if (query.narratorId !== undefined) {
      conditions.push(
        sql<boolean>`${exists(
          db
            .select({ id: audiobookBookNarrators.bookId })
            .from(audiobookBookNarrators)
            .where(
              and(
                eq(audiobookBookNarrators.bookId, audiobooks.id),
                eq(audiobookBookNarrators.narratorId, query.narratorId),
              ),
            ),
        )}`,
      );
    }
    if (query.seriesId !== undefined) {
      conditions.push(
        sql<boolean>`${exists(
          db
            .select({ id: audiobookBookSeries.bookId })
            .from(audiobookBookSeries)
            .where(
              and(
                eq(audiobookBookSeries.bookId, audiobooks.id),
                eq(audiobookBookSeries.seriesId, query.seriesId),
              ),
            ),
        )}`,
      );
    }
    if (query.rootFolderId !== undefined) {
      conditions.push(
        sql<boolean>`${exists(
          db
            .select({ id: audiobookFiles.id })
            .from(audiobookFiles)
            .innerJoin(libraryFiles, eq(libraryFiles.id, audiobookFiles.libraryFileId))
            .where(
              and(
                eq(audiobookFiles.bookId, audiobooks.id),
                eq(libraryFiles.rootFolderId, query.rootFolderId),
              ),
            ),
        )}`,
      );
    }
    if (query.genre !== undefined) {
      conditions.push(sql<boolean>`${query.genre} = any(${audiobooks.genres})`);
    }
    if (query.tag !== undefined) {
      conditions.push(sql<boolean>`${query.tag} = any(${audiobooks.tags})`);
    }
    if (query.language !== undefined) {
      conditions.push(eq(audiobooks.language, query.language));
    }
    if (query.publisher !== undefined) {
      conditions.push(eq(audiobooks.publisher, query.publisher));
    }
    if (query.decade !== undefined) {
      // The decade as the years it holds: the 1990s are the books whose
      // publish year is 1990 up to (but not including) 2000. A book without
      // a publish date is out — its extract is null. The compare runs on the
      // year, not on a constructed date: a folder can name year 0001 (#405
      // review refuses only 0000), and the decade /filters answers for it —
      // 0 — must stay askable, which make_date refuses to build (#411 review).
      conditions.push(
        sql<boolean>`${publishYear} >= ${query.decade} and ${publishYear} < ${query.decade + 10}`,
      );
    }
    if (query.abridged !== undefined) {
      conditions.push(eq(audiobooks.abridged, query.abridged));
    }
    if (query.explicit !== undefined) {
      conditions.push(eq(audiobooks.explicit, query.explicit));
    }
    if (query.missingMetadata !== undefined) {
      // Nothing established anything for the book: no match, no read and no
      // sidecar left a trace (#409 matches books by the ASIN until then).
      const nothingEstablished = and(
        isNull(audiobooks.asin),
        isNull(audiobooks.description),
        isNull(audiobooks.publisher),
        isNull(audiobooks.language),
      ) as SQL;
      // false asks the complement (#411 review): the books something did
      // establish — a filter that answered everything would be no filter.
      conditions.push(
        query.missingMetadata
          ? nothingEstablished
          : sql<boolean>`not (${nothingEstablished})`,
      );
    }
    if (query.missingFiles !== undefined) {
      // The has-file rule (#638): true asks the books it refuses, false the
      // books it answers — the books that have their files (#411 review).
      conditions.push(
        query.missingFiles ? sql<boolean>`not (${audiobookHasFile()})` : audiobookHasFile(),
      );
    }
    if (query.progress !== undefined) {
      conditions.push(sql<boolean>`${audiobookProgress(known(listener))} = ${query.progress}`);
    }
    return conditions;
  }

  /**
   * The order of the book list (#411). Every order ends in the book's id —
   * without it a page can repeat or skip a row that ties on the sort field.
   * Nulls sort last in every direction: an unknown year, duration or size
   * belongs at the end of the list, not at the front of a desc.
   */
  function orderBys(query: AudiobookListQuery, listener?: AudiobookListener): SQL[] {
    const sort = query.sort ?? 'title.asc';
    if (sort === 'random') {
      // A stable shuffle: the hash of the id never changes, so the order
      // stays the same while paging (#411).
      return [sql`md5(${audiobooks.id}::text)`, asc(audiobooks.id)];
    }
    const descending = sort.endsWith('.desc');
    // The field is what comes before the direction — '.asc' is four
    // characters, '.desc' five, so the dot's position, not a fixed slice.
    const field = sort.slice(0, sort.lastIndexOf('.'));
    const dir = descending ? sql`desc` : sql`asc`;
    switch (field) {
      case 'title': {
        // "The", "A" and "An" lead a title to its word, not to its article
        // (#411 review — "An" was missing).
        const title = query.ignoreArticles
          ? sql`regexp_replace(${audiobooks.title}, '^(The|A|An) ', '', 'i')`
          : audiobooks.title;
        return [sql`${title} ${dir}`, asc(audiobooks.id)];
      }
      case 'author':
        return [sql`${firstAuthorName} ${dir} nulls last`, asc(audiobooks.id)];
      case 'year':
        return [sql`${audiobooks.publishDate} ${dir} nulls last`, asc(audiobooks.id)];
      case 'added':
        return [sql`${audiobooks.createdAt} ${dir} nulls last`, asc(audiobooks.id)];
      case 'duration':
        return [sql`${audiobooks.durationMs} ${dir} nulls last`, asc(audiobooks.id)];
      case 'size':
        return [sql`${totalFileSize} ${dir} nulls last`, asc(audiobooks.id)];
      case 'series':
        return [sql`${seriesSequence(query.seriesId)} ${dir} nulls last`, asc(audiobooks.id)];
      case 'progress':
        return [
          sql`${audiobookProgressPart(known(listener))} ${dir} nulls last`,
          asc(audiobooks.id),
        ];
      case 'listened':
        return [sql`${audiobookListenedAt(known(listener))} ${dir} nulls last`, asc(audiobooks.id)];
      default:
        // AUDIOBOOK_SORT guards the field; this keeps the compiler honest.
        throw new Error(`unknown audiobook sort: ${sort}`);
    }
  }

  /**
   * The books of one entity, searched and paged like the list (#411 details).
   * `entityFilter` is the eq on the link's ENTITY column — authorId,
   * narratorId or seriesId — never its bookId, which the join already fixed.
   */
  async function booksOfEntity(
    link: EntityLink,
    entityFilter: SQL,
    query: ListQuery,
    order: SQL[],
  ): Promise<{ books: AudiobookListBookDto[]; total: number }> {
    const condition = and(entityFilter, bookSearch(query.q));
    const rows = await onPage(
      db
        .select(BOOK_COLUMNS)
        .from(audiobooks)
        .innerJoin(link, eq(link.bookId, audiobooks.id))
        .where(condition)
        .orderBy(...order)
        .$dynamic(),
      query,
    );
    const [countRow] = await db
      .select({ count: count() })
      .from(audiobooks)
      .innerJoin(link, eq(link.bookId, audiobooks.id))
      .where(condition);
    const credits = await creditsOfBooks(rows.map((row) => row.id));
    return {
      books: rows.map((row) => toAudiobookListDto(row, credits.get(row.id) ?? NO_CREDITS)),
      total: countRow?.count ?? 0,
    };
  }

  /** One narrator or series row, or null when it is absent (#411). */
  async function nameRow(
    table: typeof audiobookNarrators | typeof audiobookSeries,
    id: string,
  ): Promise<AudiobookNameRow | null> {
    const [row] = await db
      .select({
        id: table.id,
        name: table.name,
        sortName: table.sortName,
        createdAt: table.createdAt,
      })
      .from(table)
      .where(eq(table.id, id))
      .limit(1);
    return row ?? null;
  }

  /**
   * The name lists' rule (#411 review): the name has at least one book
   * linked to it. An edit that changes a book's author leaves the old
   * author row behind — the lists, their totals and their search answer
   * what the library holds, not every name it ever saw, and the rows would
   * pile up.
   */
  function hasLinkedBook(link: EntityLink, entity: SQL): SQL {
    return sql<boolean>`${exists(
      db.select({ id: link.bookId }).from(link).where(entity),
    )}`;
  }

  /**
   * The credits of a page of books (#411 review), by book id: the authors
   * in credit order and the series with the sequence each holds. One query
   * per list — the tiles show the author under the title and "Book 2" of a
   * series without a request per book, which the last acceptance point
   * rules out. The orders match the book detail's: positions, then names.
   */
  async function creditsOfBooks(
    bookIds: string[],
  ): Promise<Map<string, AudiobookBookCredits>> {
    const credits = new Map<string, AudiobookBookCredits>();
    if (bookIds.length === 0) return credits;
    const [authorRows, seriesRows] = await Promise.all([
      db
        .select({
          bookId: audiobookBookAuthors.bookId,
          id: audiobookAuthors.id,
          name: audiobookAuthors.name,
        })
        .from(audiobookBookAuthors)
        .innerJoin(audiobookAuthors, eq(audiobookAuthors.id, audiobookBookAuthors.authorId))
        .where(inArray(audiobookBookAuthors.bookId, bookIds))
        .orderBy(
          asc(audiobookBookAuthors.position),
          asc(audiobookAuthors.name),
          asc(audiobookAuthors.id),
        ),
      db
        .select({
          bookId: audiobookBookSeries.bookId,
          id: audiobookSeries.id,
          name: audiobookSeries.name,
          sequence: audiobookBookSeries.sequence,
        })
        .from(audiobookBookSeries)
        .innerJoin(audiobookSeries, eq(audiobookSeries.id, audiobookBookSeries.seriesId))
        .where(inArray(audiobookBookSeries.bookId, bookIds))
        .orderBy(asc(audiobookSeries.name), asc(audiobookSeries.id)),
    ]);
    for (const row of authorRows) {
      const entry = credits.get(row.bookId) ?? { authors: [], series: [] };
      entry.authors.push({ id: row.id, name: row.name });
      credits.set(row.bookId, entry);
    }
    for (const row of seriesRows) {
      const entry = credits.get(row.bookId) ?? { authors: [], series: [] };
      entry.series.push({ id: row.id, name: row.name, sequence: row.sequence });
      credits.set(row.bookId, entry);
    }
    return credits;
  }

  return {
    async getBooks(query, listener) {
      const rows = await onPage(
        db
          .select(BOOK_COLUMNS)
          .from(audiobooks)
          .where(and(bookSearch(query.q), ...bookFilters(query, listener)))
          .orderBy(...orderBys(query, listener))
          .$dynamic(),
        query,
      );
      const credits = await creditsOfBooks(rows.map((row) => row.id));
      return rows.map((row) => toAudiobookListDto(row, credits.get(row.id) ?? NO_CREDITS));
    },

    async getBookCount(query, listener) {
      return db.$count(audiobooks, and(bookSearch(query.q), ...bookFilters(query, listener)));
    },

    async getBook(bookId) {
      const [row] = await db
        .select({ ...BOOK_COLUMNS, coverSource: artworkSource('audiobook', 'cover') })
        .from(audiobooks)
        .where(eq(audiobooks.id, bookId))
        .limit(1);
      if (row === undefined) return null;
      const [authors, narrators, series, files, chapters] = await Promise.all([
        // Credit order: the position the scan read off the folder name or
        // the tags (#404), then the name; books without a position last.
        db
          .select({ ...AUTHOR_COLUMNS, position: audiobookBookAuthors.position })
          .from(audiobookBookAuthors)
          .innerJoin(audiobookAuthors, eq(audiobookAuthors.id, audiobookBookAuthors.authorId))
          .where(eq(audiobookBookAuthors.bookId, bookId))
          .orderBy(
            asc(audiobookBookAuthors.position),
            asc(audiobookAuthors.name),
            asc(audiobookAuthors.id),
          ),
        db
          .select({ ...NARRATOR_COLUMNS, position: audiobookBookNarrators.position })
          .from(audiobookBookNarrators)
          .innerJoin(audiobookNarrators, eq(audiobookNarrators.id, audiobookBookNarrators.narratorId))
          .where(eq(audiobookBookNarrators.bookId, bookId))
          .orderBy(
            asc(audiobookBookNarrators.position),
            asc(audiobookNarrators.name),
            asc(audiobookNarrators.id),
          ),
        // The series with the sequence the book holds in each (#411 review):
        // the detail answers "Book 2", not just the series name.
        db
          .select({ ...SERIES_COLUMNS, sequence: audiobookBookSeries.sequence })
          .from(audiobookBookSeries)
          .innerJoin(audiobookSeries, eq(audiobookSeries.id, audiobookBookSeries.seriesId))
          .where(eq(audiobookBookSeries.bookId, bookId))
          .orderBy(asc(audiobookSeries.name), asc(audiobookSeries.id)),
        // Play order first — the files that play come before the covers and
        // sidecars that carry none.
        db
          .select({
            id: audiobookFiles.id,
            bookId: audiobookFiles.bookId,
            libraryFileId: audiobookFiles.libraryFileId,
            role: audiobookFiles.role,
            discNumber: audiobookFiles.discNumber,
            trackNumber: audiobookFiles.trackNumber,
            playOrder: audiobookFiles.playOrder,
          })
          .from(audiobookFiles)
          .where(eq(audiobookFiles.bookId, bookId))
          .orderBy(
            asc(audiobookFiles.playOrder),
            asc(audiobookFiles.discNumber),
            asc(audiobookFiles.trackNumber),
            asc(audiobookFiles.id),
          ),
        db
          .select({
            id: audiobookChapters.id,
            bookId: audiobookChapters.bookId,
            chapterOrder: audiobookChapters.chapterOrder,
            startMs: audiobookChapters.startMs,
            endMs: audiobookChapters.endMs,
            title: audiobookChapters.title,
            source: audiobookChapters.source,
          })
          .from(audiobookChapters)
          .where(eq(audiobookChapters.bookId, bookId))
          .orderBy(asc(audiobookChapters.chapterOrder)),
      ]);
      return {
        book: toAudiobookDto(row),
        authors: authors.map(toAudiobookAuthorDto),
        narrators: narrators.map(toAudiobookNarratorDto),
        series: series.map(toAudiobookSeriesCreditDto),
        files: files.map(toAudiobookFileDto),
        chapters: chapters.map(toAudiobookChapterDto),
        coverUrl: coverOf(row.id, row.coverVersion),
        coverSource: row.coverSource,
      };
    },

    async getAuthors(query) {
      // Name order matches the books grid (#46); the web UI owns any
      // further display ordering. The has-book rule (#411 review) keeps the
      // names an edit left behind out of the list.
      const rows = await onPage(
        db
          .select(AUTHOR_COLUMNS)
          .from(audiobookAuthors)
          .where(
            and(
              containsText(query.q, audiobookAuthors.name),
              hasLinkedBook(
                audiobookBookAuthors,
                eq(audiobookBookAuthors.authorId, audiobookAuthors.id),
              ),
            ),
          )
          .orderBy(asc(audiobookAuthors.name), asc(audiobookAuthors.id))
          .$dynamic(),
        query,
      );
      return rows.map(toAudiobookAuthorDto);
    },

    async getAuthorCount(q) {
      return db.$count(
        audiobookAuthors,
        and(
          containsText(q, audiobookAuthors.name),
          hasLinkedBook(
            audiobookBookAuthors,
            eq(audiobookBookAuthors.authorId, audiobookAuthors.id),
          ),
        ),
      );
    },

    async getAuthorWithBooks(authorId, query) {
      // The author's own row, with the image's version and source (#410):
      // nameRow answers the narrator and series alike, and only the author
      // carries an image.
      const [author] = await db
        .select({ ...AUTHOR_COLUMNS, coverSource: artworkSource('audiobookAuthor', 'cover') })
        .from(audiobookAuthors)
        .where(eq(audiobookAuthors.id, authorId))
        .limit(1);
      if (author === undefined) return null;
      const { books, total } = await booksOfEntity(
        audiobookBookAuthors,
        eq(audiobookBookAuthors.authorId, authorId),
        query,
        [asc(audiobooks.title), asc(audiobooks.id)],
      );
      return {
        author: toAudiobookAuthorDto(author),
        books,
        total,
        coverSource: author.coverSource,
      };
    },

    async getNarrators(query) {
      const rows = await onPage(
        db
          .select(NARRATOR_COLUMNS)
          .from(audiobookNarrators)
          .where(
            and(
              containsText(query.q, audiobookNarrators.name),
              hasLinkedBook(
                audiobookBookNarrators,
                eq(audiobookBookNarrators.narratorId, audiobookNarrators.id),
              ),
            ),
          )
          .orderBy(asc(audiobookNarrators.name), asc(audiobookNarrators.id))
          .$dynamic(),
        query,
      );
      return rows.map(toAudiobookNarratorDto);
    },

    async getNarratorCount(q) {
      return db.$count(
        audiobookNarrators,
        and(
          containsText(q, audiobookNarrators.name),
          hasLinkedBook(
            audiobookBookNarrators,
            eq(audiobookBookNarrators.narratorId, audiobookNarrators.id),
          ),
        ),
      );
    },

    async getNarratorWithBooks(narratorId, query) {
      const narrator = await nameRow(audiobookNarrators, narratorId);
      if (narrator === null) return null;
      const { books, total } = await booksOfEntity(
        audiobookBookNarrators,
        eq(audiobookBookNarrators.narratorId, narratorId),
        query,
        [asc(audiobooks.title), asc(audiobooks.id)],
      );
      return { narrator: toAudiobookNarratorDto(narrator), books, total };
    },

    async getSeries(query) {
      const rows = await onPage(
        db
          .select(SERIES_COLUMNS)
          .from(audiobookSeries)
          .where(
            and(
              containsText(query.q, audiobookSeries.name),
              hasLinkedBook(
                audiobookBookSeries,
                eq(audiobookBookSeries.seriesId, audiobookSeries.id),
              ),
            ),
          )
          .orderBy(asc(audiobookSeries.name), asc(audiobookSeries.id))
          .$dynamic(),
        query,
      );
      return rows.map(toAudiobookSeriesDto);
    },

    async getSeriesCount(q) {
      return db.$count(
        audiobookSeries,
        and(
          containsText(q, audiobookSeries.name),
          hasLinkedBook(
            audiobookBookSeries,
            eq(audiobookBookSeries.seriesId, audiobookSeries.id),
          ),
        ),
      );
    },

    async getSeriesWithBooks(seriesId, query) {
      const series = await nameRow(audiobookSeries, seriesId);
      if (series === null) return null;
      // The series page's own order: the numeric sequences first (2 before
      // 10, 0.5 before 1), the unnumbered last (#411).
      const { books, total } = await booksOfEntity(
        audiobookBookSeries,
        eq(audiobookBookSeries.seriesId, seriesId),
        query,
        [sql`${seriesSequence(seriesId)} asc nulls last`, asc(audiobooks.title), asc(audiobooks.id)],
      );
      return { series: toAudiobookSeriesDto(series), books, total };
    },

    async getFilterValues() {
      // What the library actually holds (#411): distinct values, ordered —
      // the genre and tag arrays contribute their entries through unnest.
      const [genreRows, tagRows, languageRows, publisherRows, decadeRows] = await Promise.all([
        db
          .selectDistinct({ value: sql<string>`${sql`unnest(${audiobooks.genres})`}`.mapWith(String) })
          .from(audiobooks)
          .orderBy(sql`${sql`unnest(${audiobooks.genres})`}`),
        db
          .selectDistinct({ value: sql<string>`${sql`unnest(${audiobooks.tags})`}`.mapWith(String) })
          .from(audiobooks)
          .orderBy(sql`${sql`unnest(${audiobooks.tags})`}`),
        db
          .selectDistinct({ value: audiobooks.language })
          .from(audiobooks)
          .where(isNotNull(audiobooks.language))
          .orderBy(asc(audiobooks.language)),
        db
          .selectDistinct({ value: audiobooks.publisher })
          .from(audiobooks)
          .where(isNotNull(audiobooks.publisher))
          .orderBy(asc(audiobooks.publisher)),
        db
          .selectDistinct({
            value: sql<number>`(extract(year from ${audiobooks.publishDate})::int / 10) * 10`.mapWith(
              Number,
            ),
          })
          .from(audiobooks)
          .where(isNotNull(audiobooks.publishDate))
          .orderBy(sql`(extract(year from ${audiobooks.publishDate})::int / 10) * 10`),
      ]);
      return {
        genres: genreRows.map((row) => row.value),
        tags: tagRows.map((row) => row.value),
        languages: languageRows.map((row) => row.value).filter((value) => value !== null),
        publishers: publisherRows.map((row) => row.value).filter((value) => value !== null),
        decades: decadeRows.map((row) => row.value),
      };
    },

    async getRecentlyAdded(query) {
      const hasFile = audiobookHasFile();
      const rows = await onPage(
        db
          .select(BOOK_COLUMNS)
          .from(audiobooks)
          .where(hasFile)
          .orderBy(desc(audiobooks.createdAt), asc(audiobooks.id))
          .$dynamic(),
        query,
      );
      // totalOf's rule: the rows are every answer when the caller asked for
      // no page, so the count is only worth a query when they did.
      const total =
        query.limit === undefined && query.offset === undefined
          ? rows.length
          : await db.$count(audiobooks, hasFile);
      const credits = await creditsOfBooks(rows.map((row) => row.id));
      return {
        books: rows.map((row) => toAudiobookListDto(row, credits.get(row.id) ?? NO_CREDITS)),
        total,
      };
    },
  };
}