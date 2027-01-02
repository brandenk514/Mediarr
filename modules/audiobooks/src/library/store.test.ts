import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { artworkUrl } from '@mediarr/shared';
import {
  createAudiobookLibraryStore,
  parseAudiobookChapterSourceOrNull,
  toAudiobookAuthorDto,
  toAudiobookChapterDto,
  toAudiobookDto,
  toAudiobookFileDto,
  toAudiobookListDto,
  toAudiobookNarratorDto,
  toAudiobookSeriesCreditDto,
  toAudiobookSeriesDto,
  type AudiobookAuthorRow,
  type AudiobookChapterRow,
  type AudiobookFileRow,
  type AudiobookLibraryRow,
  type AudiobookNameRow,
} from './store.js';

/**
 * Pure mapper coverage for the audiobooks library store (#411) — the
 * audiobooks counterpart of the books store test (#46). The browse, search
 * and filter API validates and serializes DTO-shaped store results, so the
 * never-guessed chapter-source rule is pinned here, where the
 * serialization lives. The search, filter, sort and has-file SQL (#638) is
 * pinned here too, against a recording driver.
 */

function bookRow(overrides: Partial<AudiobookLibraryRow> = {}): AudiobookLibraryRow {
  return {
    id: 'book-1',
    title: 'The Hobbit',
    subtitle: null,
    description: null,
    publisher: 'Mariner Books',
    publishDate: '1937-01-01',
    publishPrecision: 'year',
    language: 'en',
    asin: null,
    isbn: null,
    explicit: false,
    abridged: false,
    genres: ['Fantasy'],
    tags: ['classic'],
    durationMs: null,
    path: '/data/media/audiobooks/J.R.R. Tolkien/The Hobbit',
    monitored: true,
    missingSince: null,
    lockedFields: [],
    createdAt: new Date('2026-12-15T00:00:00.000Z'),
    coverVersion: null,
    ...overrides,
  };
}

function nameRow(overrides: Partial<AudiobookNameRow> = {}): AudiobookNameRow {
  return {
    id: 'author-1',
    name: 'J.R.R. Tolkien',
    sortName: 'Tolkien, J.R.R.',
    createdAt: new Date('2026-12-15T00:00:00.000Z'),
    ...overrides,
  };
}

/** An author row: the name shape plus the image's version (#410). */
function authorRow(overrides: Partial<AudiobookAuthorRow> = {}): AudiobookAuthorRow {
  return { ...nameRow(), coverVersion: null, ...overrides };
}

function fileRow(overrides: Partial<AudiobookFileRow> = {}): AudiobookFileRow {
  return {
    id: 'file-1',
    bookId: 'book-1',
    libraryFileId: 'lf-1',
    role: 'audio',
    discNumber: 1,
    trackNumber: 3,
    playOrder: 3,
    ...overrides,
  };
}

function chapterRow(overrides: Partial<AudiobookChapterRow> = {}): AudiobookChapterRow {
  return {
    id: 'chapter-1',
    bookId: 'book-1',
    chapterOrder: 1,
    startMs: 0,
    endMs: 60_000,
    title: 'A Long-expected Party',
    source: 'embedded',
    ...overrides,
  };
}

describe('toAudiobookDto (issue #411)', () => {
  it('serializes the timestamps as ISO-8601 and keeps the rest of the row intact', () => {
    expect(toAudiobookDto(bookRow({ missingSince: new Date('2026-12-20T00:00:00.000Z') }))).toEqual({
      id: 'book-1',
      title: 'The Hobbit',
      subtitle: null,
      description: null,
      publisher: 'Mariner Books',
      publishDate: '1937-01-01',
      publishPrecision: 'year',
      language: 'en',
      asin: null,
      isbn: null,
      explicit: false,
      abridged: false,
      genres: ['Fantasy'],
      tags: ['classic'],
      durationMs: null,
      path: '/data/media/audiobooks/J.R.R. Tolkien/The Hobbit',
      monitored: true,
      missingSince: '2026-12-20T00:00:00.000Z',
      lockedFields: [],
      createdAt: '2026-12-15T00:00:00.000Z',
    });
  });

  it('reports a book that was never missing with a null missingSince', () => {
    expect(toAudiobookDto(bookRow()).missingSince).toBeNull();
  });
});

describe('toAudiobookListDto and toAudiobookSeriesCreditDto (issue #411 review)', () => {
  it('answers a list book without its folder path and with the page credits', () => {
    const list = toAudiobookListDto(bookRow(), {
      authors: [{ id: 'author-1', name: 'J.R.R. Tolkien' }],
      series: [{ id: 'series-1', name: 'Middle-earth', sequence: '2' }],
    });

    // The acceptance point: list answers never carry the folder path — the
    // key is not there at all, not a null in it.
    expect(list).not.toHaveProperty('path');
    expect(list.authors).toEqual([{ id: 'author-1', name: 'J.R.R. Tolkien' }]);
    expect(list.series).toEqual([{ id: 'series-1', name: 'Middle-earth', sequence: '2' }]);
    // The rest of the book passes through untouched.
    expect(list.title).toBe('The Hobbit');
    expect(list.createdAt).toBe('2026-12-15T00:00:00.000Z');
    // The cover's address comes with the row, the books module's rule (#46,
    // #410) — null while the book carries no cover.
    expect(list.coverUrl).toBeNull();
  });

  it('answers a list book with the address of the cover it carries (#410)', () => {
    const list = toAudiobookListDto(bookRow({ coverVersion: 'v1' }), {
      authors: [],
      series: [],
    });
    expect(list.coverUrl).toBe(artworkUrl('audiobook', 'book-1', 'cover', 'v1'));
  });

  it('answers the series a book belongs to with the sequence it holds', () => {
    expect(
      toAudiobookSeriesCreditDto({
        id: 'series-1',
        name: 'Middle-earth',
        sortName: null,
        createdAt: new Date('2026-12-15T00:00:00.000Z'),
        sequence: '0.5',
      }),
    ).toEqual({ id: 'series-1', name: 'Middle-earth', sequence: '0.5' });
    expect(
      toAudiobookSeriesCreditDto({
        id: 'series-2',
        name: 'Unnumbered',
        sortName: null,
        createdAt: new Date('2026-12-15T00:00:00.000Z'),
        sequence: null,
      }).sequence,
    ).toBeNull();
  });
});

describe('name and file DTOs (issue #411)', () => {
  it('serializes the authors, narrators and series alike', () => {
    const expected = {
      id: 'author-1',
      name: 'J.R.R. Tolkien',
      sortName: 'Tolkien, J.R.R.',
      createdAt: '2026-12-15T00:00:00.000Z',
    };
    // Only the author carries an image: its address rides with the row
    // (#410), null until one is set. The narrator and the series do not.
    expect(toAudiobookAuthorDto(authorRow())).toEqual({ ...expected, coverUrl: null });
    expect(toAudiobookNarratorDto(nameRow())).toEqual(expected);
    expect(toAudiobookSeriesDto(nameRow())).toEqual(expected);
  });

  it('gives an author the address of the image they carry (#410)', () => {
    expect(toAudiobookAuthorDto(authorRow({ coverVersion: 'v1' })).coverUrl).toBe(
      artworkUrl('audiobookAuthor', 'author-1', 'cover', 'v1'),
    );
  });

  it('passes the file facts through untouched', () => {
    expect(toAudiobookFileDto(fileRow())).toEqual({
      id: 'file-1',
      bookId: 'book-1',
      libraryFileId: 'lf-1',
      role: 'audio',
      discNumber: 1,
      trackNumber: 3,
      playOrder: 3,
    });
  });
});

describe('parseAudiobookChapterSourceOrNull (issue #411)', () => {
  it('passes the vocabulary through and nothing else', () => {
    for (const source of ['overdrive', 'embedded', 'file', 'metadata_json'] as const) {
      expect(parseAudiobookChapterSourceOrNull(source), source).toBe(source);
    }
  });

  // The column is free text; the DTO answers only the vocabulary. A value
  // outside it is reported as null, never guessed — the books store's rule
  // for its quality slot (#36).
  it('reports values outside the vocabulary as null instead of guessing', () => {
    for (const value of ['handwritten', '', 'Embedded', 'overdrive ', null]) {
      expect(parseAudiobookChapterSourceOrNull(value), String(value)).toBeNull();
    }
  });

  it('the chapter DTO carries the parsed source and the order', () => {
    expect(toAudiobookChapterDto(chapterRow())).toEqual({
      id: 'chapter-1',
      bookId: 'book-1',
      order: 1,
      startMs: 0,
      endMs: 60_000,
      title: 'A Long-expected Party',
      source: 'embedded',
    });
    expect(toAudiobookChapterDto(chapterRow({ source: 'by hand' })).source).toBeNull();
  });
});

/**
 * A driver that records each query and answers with no rows — the books
 * store test's driver, count-aware the way the server's module-lists test
 * is (#395): $count reads rows[0].count, so a count query answers a count.
 */
function recordingDb() {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params, method) => {
      queries.push({ sql, params });
      if (!sql.includes('count(*)')) return { rows: [] };
      return { rows: [method === 'execute' ? { count: 0 } : [0]] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

/** Answers each query by the first pattern it matches, and records them all. */
function answeringDb(answers: [RegExp, unknown[][]][]) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: answers.find(([pattern]) => pattern.test(sql))?.[1] ?? [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

describe('audiobooks library store — the book list SQL (#411)', () => {
  it('orders by the title and the id by default, so pages never overlap', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({});

    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('order by "audiobooks"."title" asc, "audiobooks"."id" asc');
  });

  it('searches titles, subtitles, the linked names, tags and genres', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ q: 'hobbit' });

    expect(queries).toHaveLength(1);
    const sql = queries[0]?.sql ?? '';
    // The shared text condition (#395): title and subtitle, case-insensitive.
    // The parameter slot is not pinned: the cover's version subselect (#410)
    // takes the leading slots, and the column is what this test is about.
    expect(sql).toContain('"audiobooks"."title" ilike $');
    expect(sql).toContain('"audiobooks"."subtitle" ilike $');
    // The names a book credits: an exists over each link table.
    expect(sql).toContain('inner join "audiobook_authors"');
    expect(sql).toContain('inner join "audiobook_narrators"');
    expect(sql).toContain('inner join "audiobook_series"');
    // Tags and genres are arrays: unnest makes each entry searchable.
    expect(sql).toContain('unnest("audiobooks"."tags")');
    expect(sql).toContain('unnest("audiobooks"."genres")');
  });

  it('keeps LIKE metacharacters in the search text literal', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ q: '50%_off' });

    expect(queries[0]?.params).toContain('%50\\%\\_off%');
  });

  it('applies every filter given — they combine', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({
      genre: 'Sci-Fi',
      language: 'en',
      publisher: 'Audible',
      abridged: true,
      explicit: false,
    });

    const sql = queries[0]?.sql ?? '';
    expect(sql).toContain('= any("audiobooks"."genres")');
    expect(sql).toContain('"audiobooks"."language" = $');
    expect(sql).toContain('"audiobooks"."publisher" = $');
    expect(sql).toContain('"audiobooks"."abridged" = $');
    expect(sql).toContain('"audiobooks"."explicit" = $');
  });

  it('filters a decade by the years it holds — 1990 is 1990 up to 2000 — on the year, not a built date', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ decade: 1990 });

    // The compare runs on the extract, not on make_date: make_date refuses
    // year 0, and the decade /filters answers for a year-0001 book is 0
    // (#411 review) — every decade the filter offers must stay askable.
    expect(queries[0]?.sql).toContain('extract(year from "audiobooks"."publish_date") >= $');
    expect(queries[0]?.sql).toContain('extract(year from "audiobooks"."publish_date") < $');
    expect(queries[0]?.params).toContain(1990);
    expect(queries[0]?.params).toContain(2000);
  });

  it('filters missing-metadata books by the four facts nothing established', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ missingMetadata: true });

    expect(queries[0]?.sql).toContain(
      '("audiobooks"."asin" is null and "audiobooks"."description" is null ' +
        'and "audiobooks"."publisher" is null and "audiobooks"."language" is null)',
    );
  });

  it('answers missingMetadata=false with the books something did establish (#411 review)', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ missingMetadata: false });

    const sql = queries[0]?.sql ?? '';
    // The complement of the four-facts rule: not all four null — a book
    // with an ASIN, a description, a publisher or a language answers.
    expect(sql).toContain('not ((');
    expect(sql).toContain('"audiobooks"."asin" is null and "audiobooks"."description" is null');
    expect(sql).toContain('"audiobooks"."publisher" is null and "audiobooks"."language" is null))');
  });

  it('filters missing-files books by the has-file rule (#638/#639) negated', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ missingFiles: true });

    const sql = queries[0]?.sql ?? '';
    expect(sql).toContain('not (exists');
    expect(sql).toContain("af.role = 'audio'");
    expect(sql).toContain('lf.gone_at is null');
  });

  it('answers missingFiles=false with the books that have their files (#411 review)', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ missingFiles: false });

    const sql = queries[0]?.sql ?? '';
    // The has-file rule itself, not negated — the rule that is.
    expect(sql).toContain('exists');
    expect(sql).toContain("af.role = 'audio'");
    expect(sql).toContain('lf.gone_at is null');
    expect(sql).not.toContain('not (exists');
  });

  it('filters by the entities through their link tables', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({
      authorId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
      narratorId: 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e',
      seriesId: 'c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f',
      rootFolderId: 'd4e5f6a7-b8c9-4d0e-9f1a-2b3c4d5e6f70',
    });

    const sql = queries[0]?.sql ?? '';
    expect(sql).toContain('"audiobook_book_authors"."author_id" = $');
    expect(sql).toContain('"audiobook_book_narrators"."narrator_id" = $');
    expect(sql).toContain('"audiobook_book_series"."series_id" = $');
    expect(sql).toContain('"library_files"."root_folder_id" = $');
  });
});

describe('audiobooks library store — the sorts (#411)', () => {
  it('orders titles without their leading article when asked — "The", "A" and "An" (#411 review)', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ sort: 'title.desc', ignoreArticles: true });

    expect(queries[0]?.sql).toContain(
      `regexp_replace("audiobooks"."title", '^(The|A|An) ', '', 'i') desc`,
    );
  });

  it('leaves gone files out of the size sort (#411 review)', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ sort: 'size.desc' });

    // A file the scanner marked gone is no file (#639): its size must not
    // sort a book that has nothing on disk above one that does.
    expect(queries[0]?.sql).toContain('sum(stored.size)');
    expect(queries[0]?.sql).toContain('stored.gone_at is null');
  });

  it('shuffles randomly by a hash of the id, so the order stays the same while paging', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ sort: 'random' });

    expect(queries[0]?.sql).toContain('md5("audiobooks"."id"::text)');
    // The shuffle still ends in the id: two books with equal hashes never
    // turn up on two pages.
    expect(queries[0]?.sql).toContain('md5("audiobooks"."id"::text), "audiobooks"."id" asc');
  });

  it('orders series by their numeric sequence, text sequences last', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ sort: 'series.asc' });

    const sql = queries[0]?.sql ?? '';
    expect(sql).toContain(`'^[0-9]+(\\.[0-9]+)?$'`);
    expect(sql).toContain('nulls last, "audiobooks"."id" asc');
  });

  it('sorts nulls last in every direction — an unknown year belongs at the end', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ sort: 'year.desc' });

    expect(queries[0]?.sql).toContain('"audiobooks"."publish_date" desc nulls last');
  });

  it('orders by the first author credit, then by the name', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ sort: 'author.asc' });

    expect(queries[0]?.sql).toContain('order by link.position nulls last');
    expect(queries[0]?.sql).toContain('coalesce(credit.sort_name, credit.name)');
  });
});

describe('audiobooks library store — the page credits (#411 review)', () => {
  // The book row in BOOK_COLUMNS order, answered to the page query only —
  // the last value is the cover's version (#410).
  const BOOK_ROW = [
    'book-1',
    'The Hobbit',
    null,
    null,
    null,
    '1937-01-01',
    'year',
    'en',
    null,
    null,
    false,
    false,
    [],
    [],
    null,
    null,
    true,
    null,
    [],
    '2026-12-15 00:00:00+00',
    'v1',
  ];

  it('reads the authors and the series of a page in one query each', async () => {
    const { db, queries } = answeringDb([[/from "audiobooks" where/, [BOOK_ROW]]]);
    // A search text: the page query then carries a where clause, the shape
    // the driver answers, and the page comes back with one book.
    const books = await createAudiobookLibraryStore(db).getBooks({ q: 'hobbit' });

    // The page, then the two credit reads — one per page, not per book,
    // which the last acceptance point rules out.
    expect(queries).toHaveLength(3);
    expect(books).toHaveLength(1);
    expect(books[0]?.authors).toEqual([]);
    expect(books[0]?.series).toEqual([]);
    // The acceptance point: no folder path in a list answer.
    expect(books[0]).not.toHaveProperty('path');
    // The cover's address comes with the row, the books module's rule (#46,
    // #410) — no request per tile.
    expect(books[0]?.coverUrl).toBe(artworkUrl('audiobook', 'book-1', 'cover', 'v1'));
    const sqls = queries.map((query) => query.sql);
    // The authors come in credit order — the link's position, then the
    // name — the way the book detail's do.
    expect(sqls.some((sql) => /"audiobook_book_authors"."position" asc/.test(sql))).toBe(true);
    // Both credit reads are bounded by the page's book ids.
    expect(sqls.some((sql) => sql.includes('"audiobook_book_authors"."book_id" in '))).toBe(true);
    expect(sqls.some((sql) => sql.includes('"audiobook_book_series"."book_id" in '))).toBe(true);
    // The series credit carries the sequence the book holds in it (#411
    // review — the tiles show "Book 2").
    expect(sqls.some((sql) => sql.includes('"audiobook_book_series"."sequence"'))).toBe(true);
  });

  it('answers a page with no books without a credit read', async () => {
    const { db, queries } = recordingDb();
    const books = await createAudiobookLibraryStore(db).getBooks({});
    expect(books).toEqual([]);
    expect(queries).toHaveLength(1);
  });
});

describe('audiobooks library store — paging (#411)', () => {
  it('limits and offsets in SQL, not in memory', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getBooks({ limit: 20, offset: 40 });

    expect(queries[0]?.sql).toContain('limit $');
    expect(queries[0]?.sql).toContain('offset $');
    expect(queries[0]?.params).toContain(20);
    expect(queries[0]?.params).toContain(40);
  });

  it('counts the same query the list answers', async () => {
    const { db, queries } = recordingDb();
    const total = await createAudiobookLibraryStore(db).getBookCount({ q: 'hobbit', abridged: true });

    expect(total).toBe(0);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('count(*)');
    expect(queries[0]?.sql).toContain('"audiobooks"."title" ilike $1');
  });
});

describe('audiobooks library store — the book detail (#411)', () => {
  const BOOK_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

  it('answers an absent book with null after one query', async () => {
    const { db, queries } = recordingDb();
    const detail = await createAudiobookLibraryStore(db).getBook(BOOK_ID);

    expect(detail).toBeNull();
    expect(queries).toHaveLength(1);
  });

  it('asks for the names, files and chapters of a found book', async () => {
    // The book row in BOOK_COLUMNS order plus the cover's source (#410):
    // the driver answers it to the book lookup and nothing else, so the
    // detail's lists come back empty and the child queries' shapes are
    // what the test pins. The last two values are the cover's version and
    // the source it came from.
    const book = [
      'book-1',
      'The Hobbit',
      null,
      null,
      null,
      '1937-01-01',
      'year',
      'en',
      null,
      null,
      false,
      false,
      [],
      [],
      null,
      null,
      true,
      null,
      [],
      '2026-12-15 00:00:00+00',
      'v1',
      'manual',
    ];
    const { db, queries } = answeringDb([[/from "audiobooks" where/, [book]]]);
    const detail = await createAudiobookLibraryStore(db).getBook(BOOK_ID);

    expect(detail?.book.id).toBe('book-1');
    expect(detail?.book.createdAt).toBe('2026-12-15T00:00:00.000Z');
    // The detail says where the cover is from, so the web can offer Remove
    // for one a hand set (#826 review, for #414).
    expect(detail?.coverUrl).toBe(artworkUrl('audiobook', 'book-1', 'cover', 'v1'));
    expect(detail?.coverSource).toBe('manual');
    expect(detail?.authors).toEqual([]);
    expect(detail?.narrators).toEqual([]);
    expect(detail?.series).toEqual([]);
    expect(detail?.files).toEqual([]);
    expect(detail?.chapters).toEqual([]);
    // The book lookup, then the five reads beside it.
    expect(queries).toHaveLength(6);
    const sqls = queries.map((query) => query.sql);
    // The names come in credit order: the link's position, then the name,
    // then the id (#404's position rule).
    expect(sqls.some((sql) => /"audiobook_book_authors"."position" asc/.test(sql))).toBe(true);
    expect(sqls.some((sql) => /"audiobook_book_narrators"."position" asc/.test(sql))).toBe(true);
    // The series come with the sequence the book holds in each (#411
    // review): the detail answers "Book 2", not just the series name.
    expect(sqls.some((sql) => sql.includes('"audiobook_book_series"."sequence"'))).toBe(true);
    // The files play first: play order, then disc, then track.
    expect(sqls.some((sql) => /"audiobook_files"."play_order" asc/.test(sql))).toBe(true);
    // The chapters in book order.
    expect(sqls.some((sql) => /"audiobook_chapters"."chapter_order" asc/.test(sql))).toBe(true);
  });
});

describe('audiobooks library store — recently added (#411)', () => {
  it('shows only books with a file, newest first', async () => {
    const { db, queries } = recordingDb();
    const result = await createAudiobookLibraryStore(db).getRecentlyAdded({});

    expect(result).toEqual({ books: [], total: 0 });
    const sql = queries[0]?.sql ?? '';
    expect(sql).toContain("af.role = 'audio'");
    expect(sql).toContain('order by "audiobooks"."created_at" desc, "audiobooks"."id" asc');
  });

  it('counts the library when the caller asks for a page', async () => {
    const { db, queries } = recordingDb();
    const result = await createAudiobookLibraryStore(db).getRecentlyAdded({ limit: 10 });

    // The page query, then the count — the rows are not every answer.
    expect(result.total).toBe(0);
    expect(queries).toHaveLength(2);
    expect(queries[1]?.sql).toContain('count(*)');
  });
});

describe('audiobooks library store — the filter values (#411)', () => {
  it('offers what the library holds, distinct and ordered', async () => {
    const { db, queries } = recordingDb();
    const values = await createAudiobookLibraryStore(db).getFilterValues();

    expect(values).toEqual({ genres: [], tags: [], languages: [], publishers: [], decades: [] });
    expect(queries).toHaveLength(5);
    const sqls = queries.map((query) => query.sql);
    expect(sqls.some((sql) => sql.includes('select distinct') && sql.includes('unnest("audiobooks"."genres")'))).toBe(true);
    expect(sqls.some((sql) => sql.includes('unnest("audiobooks"."tags")'))).toBe(true);
    expect(sqls.some((sql) => sql.includes('"audiobooks"."language"') && sql.includes('is not null'))).toBe(true);
    expect(sqls.some((sql) => sql.includes('"audiobooks"."publisher"') && sql.includes('is not null'))).toBe(true);
    expect(sqls.some((sql) => sql.includes('extract(year from "audiobooks"."publish_date")'))).toBe(true);
  });
});

describe('audiobooks library store — the name lists (#411)', () => {
  it('searches the name and orders by it', async () => {
    const { db, queries } = recordingDb();
    await createAudiobookLibraryStore(db).getAuthors({ q: 'tolkien' });

    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('"audiobook_authors"."name" ilike $');
    expect(queries[0]?.sql).toContain('order by "audiobook_authors"."name" asc, "audiobook_authors"."id" asc');
  });

  it('keeps names without a book out of the three lists, their totals and their search (#411 review)', async () => {
    // An edit that changes a book's author leaves the old author row behind;
    // the lists answer what the library holds, not every name it saw.
    const { db, queries } = recordingDb();
    const store = createAudiobookLibraryStore(db);
    await store.getAuthors({ q: 'solo' });
    await store.getAuthorCount('solo');
    await store.getNarrators({});
    await store.getNarratorCount();
    await store.getSeries({});
    await store.getSeriesCount();

    expect(queries).toHaveLength(6);
    const authorSql = queries[0]?.sql ?? '';
    expect(authorSql).toContain('exists');
    expect(authorSql).toContain('"audiobook_book_authors"."author_id" = "audiobook_authors"."id"');
    expect(queries[1]?.sql).toContain('"audiobook_book_authors"."author_id" = "audiobook_authors"."id"');
    const narratorSql = queries[2]?.sql ?? '';
    expect(narratorSql).toContain('"audiobook_book_narrators"."narrator_id" = "audiobook_narrators"."id"');
    expect(queries[3]?.sql).toContain('"audiobook_book_narrators"."narrator_id" = "audiobook_narrators"."id"');
    const seriesSql = queries[4]?.sql ?? '';
    expect(seriesSql).toContain('"audiobook_book_series"."series_id" = "audiobook_series"."id"');
    expect(queries[5]?.sql).toContain('"audiobook_book_series"."series_id" = "audiobook_series"."id"');
  });

  it('answers an absent author with null after the lookup', async () => {
    const { db, queries } = recordingDb();
    const detail = await createAudiobookLibraryStore(db).getAuthorWithBooks(
      'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
      {},
    );

    expect(detail).toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('from "audiobook_authors"');
  });

  it('answers a found author with their books in title order', async () => {
    // The author row in AUTHOR_COLUMNS order plus the image's source (#410):
    // the version and the source the image came from, last.
    const author = [
      'author-1',
      'J.R.R. Tolkien',
      'Tolkien, J.R.R.',
      '2026-12-15 00:00:00+00',
      'v1',
      'manual',
    ];
    // The book row in BOOK_COLUMNS order, answered to the page query only —
    // the count stays unanswered, so the total stays 0.
    const book = [
      'book-1',
      'The Hobbit',
      null,
      null,
      null,
      '1937-01-01',
      'year',
      'en',
      null,
      null,
      false,
      false,
      [],
      [],
      null,
      null,
      true,
      null,
      [],
      '2026-12-15 00:00:00+00',
      'v1',
    ];
    const { db, queries } = answeringDb([
      [/from "audiobook_authors" where/, [author]],
      [/order by "audiobooks"."title" asc/, [book]],
    ]);
    const detail = await createAudiobookLibraryStore(db).getAuthorWithBooks(
      'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
      {},
    );

    expect(detail?.author.name).toBe('J.R.R. Tolkien');
    // The author carries the image's address and the detail the source it
    // came from, the way the book detail does (#410, for #414).
    expect(detail?.author.coverUrl).toBe(artworkUrl('audiobookAuthor', 'author-1', 'cover', 'v1'));
    expect(detail?.coverSource).toBe('manual');
    expect(detail?.books.map((item) => item.title)).toEqual(['The Hobbit']);
    expect(detail?.books[0]?.coverUrl).toBe(artworkUrl('audiobook', 'book-1', 'cover', 'v1'));
    // The lookup, the book page, the count, and the page's two credit reads
    // — the books of an entity carry their credits like every list (#411
    // review), and no folder path.
    expect(queries).toHaveLength(5);
    expect(queries[1]?.sql).toContain('inner join "audiobook_book_authors"');
    // The page filters the link by its ENTITY column; by the book_id it
    // would match no author's books at all.
    expect(queries[1]?.sql).toContain('where "audiobook_book_authors"."author_id" = $');
    expect(queries[1]?.sql).toContain('order by "audiobooks"."title" asc, "audiobooks"."id" asc');
    expect(queries[3]?.sql).toContain('"audiobook_book_authors"."book_id" in ');
    expect(queries[4]?.sql).toContain('"audiobook_book_series"."book_id" in ');
    expect(detail?.books[0]).not.toHaveProperty('path');
  });

  it('answers a found narrator through the narrator link', async () => {
    const narrator = ['narrator-1', 'Andy Serkis', null, '2026-12-15 00:00:00+00'];
    const { db, queries } = answeringDb([[/from "audiobook_narrators" where/, [narrator]]]);
    const detail = await createAudiobookLibraryStore(db).getNarratorWithBooks(
      'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e',
      {},
    );

    expect(detail?.narrator.name).toBe('Andy Serkis');
    // The lookup, the book page, the count — the page answers no books, so
    // no credit read runs for it (#411 review).
    expect(queries).toHaveLength(3);
    expect(queries[1]?.sql).toContain('inner join "audiobook_book_narrators"');
    expect(queries[1]?.sql).toContain('where "audiobook_book_narrators"."narrator_id" = $');
  });

  it('answers a found series with its books in the series page order', async () => {
    const series = ['series-1', 'Discworld', null, '2026-12-15 00:00:00+00'];
    const { db, queries } = answeringDb([[/from "audiobook_series" where/, [series]]]);
    const detail = await createAudiobookLibraryStore(db).getSeriesWithBooks(
      'c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f',
      {},
    );

    expect(detail?.series.name).toBe('Discworld');
    expect(queries).toHaveLength(3);
    const sql = queries[1]?.sql ?? '';
    expect(sql).toContain('inner join "audiobook_book_series"');
    expect(sql).toContain('where "audiobook_book_series"."series_id" = $');
    // The sequence order, scoped to this series — the numeric-first rule
    // (#411) with its double backslash intact.
    expect(sql).toContain(`'^[0-9]+(\\.[0-9]+)?$'`);
    expect(sql).toContain('and link.series_id = $');
    expect(sql).toContain('asc nulls last, "audiobooks"."title" asc');
  });
});