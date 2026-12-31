import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { mediaItemArtworkPath } from '@mediarr/shared';
import {
  bookCoverUrl,
  createBooksLibraryStore,
  parseBookFileQualityOrNull,
  toBookAuthorDto,
  toBookDto,
  toBookEditionDto,
  toBookLibraryBookDto,
  toBookWantedEditionDto,
  type BookAuthorLibraryRow,
  type BookEditionCandidateRow,
  type BookLibraryRow,
} from './store.js';

/**
 * Pure mapper coverage for the books library store (#46) — the books
 * counterpart of the movies store test (#36). The library-view routes
 * validate and serialize DTO-shaped store results, so the never-guessed
 * quality-slot rule is pinned here, where the serialization lives. The
 * upgrade-candidate query's has-file rule (#639 review) is pinned here
 * too, against a recording driver.
 */

function editionRow(overrides: Partial<BookEditionCandidateRow> = {}): BookEditionCandidateRow {
  return {
    id: 'edition-1',
    bookId: 'book-1',
    editionKey: 'OL33891995M',
    isbn10: '054792822X',
    isbn13: '9780547928227',
    format: 'epub',
    mediaItemId: 'mi-1',
    filePath: '/data/media/books/J.R.R. Tolkien/The Hobbit.epub',
    quality: { format: 'epub', gradedFrom: 'filename' },
    authorQualityProfileId: null,
    authorName: 'J.R.R. Tolkien',
    bookTitle: 'The Hobbit',
    coverItemId: null,
    coverVersion: null,
    ...overrides,
  };
}

function authorRow(overrides: Partial<BookAuthorLibraryRow> = {}): BookAuthorLibraryRow {
  return {
    id: 'author-1',
    authorKey: 'OL26320A',
    name: 'J.R.R. Tolkien',
    sortName: null,
    monitored: true,
    path: null,
    qualityProfileId: null,
    createdAt: new Date('2026-12-15T00:00:00.000Z'),
    ...overrides,
  };
}

function bookRow(overrides: Partial<BookLibraryRow> = {}): BookLibraryRow {
  return {
    id: 'book-1',
    authorId: 'author-1',
    title: 'The Hobbit',
    workKey: 'OL27482W',
    year: 1937,
    monitored: true,
    createdAt: new Date('2026-12-15T00:00:00.000Z'),
    ...overrides,
  };
}

describe('toBookEditionDto — quality slot (issue #45)', () => {
  it('passes a graded quality through for the UI badges', () => {
    const dto = toBookEditionDto(editionRow());
    expect(dto.quality).toEqual({ format: 'epub', gradedFrom: 'filename' });
  });

  it('reports editions without a grade as null quality', () => {
    expect(toBookEditionDto(editionRow({ quality: null })).quality).toBeNull();
  });

  // The jsonb slot predates the BOOK_FILE_QUALITY contract and can hold
  // anything; a shape that doesn't validate is ungraded, never guessed —
  // the same rule the movie serializer pins (#36).
  it('reports malformed or incomplete jsonb as null instead of guessing', () => {
    const cases: Array<[string, unknown]> = [
      ['missing gradedFrom', { format: 'epub' }],
      ['unknown format', { format: 'fb2', gradedFrom: 'filename' }],
      ['wrong gradedFrom', { format: 'epub', gradedFrom: 'probe' }],
      ['not an object', 'epub'],
      ['array', []],
    ];
    for (const [name, quality] of cases) {
      expect(toBookEditionDto(editionRow({ quality })).quality, name).toBeNull();
    }
  });

  it('passes the row fields through untouched', () => {
    expect(toBookEditionDto(editionRow())).toEqual({
      id: 'edition-1',
      bookId: 'book-1',
      editionKey: 'OL33891995M',
      isbn10: '054792822X',
      isbn13: '9780547928227',
      format: 'epub',
      mediaItemId: 'mi-1',
      filePath: '/data/media/books/J.R.R. Tolkien/The Hobbit.epub',
      quality: { format: 'epub', gradedFrom: 'filename' },
    });
  });
});

describe('toBookWantedEditionDto (issue #46)', () => {
  it('spreads the edition fields and adds the hierarchy context', () => {
    const row = { ...editionRow({ coverItemId: 'mi-1' }), preferredQuality: { format: 'epub' as const } };
    expect(toBookWantedEditionDto(row)).toEqual({
      ...toBookEditionDto(editionRow()),
      authorName: 'J.R.R. Tolkien',
      bookTitle: 'The Hobbit',
      coverUrl: mediaItemArtworkPath('mi-1'),
      preferredQuality: { format: 'epub' },
    });
  });
});

describe('toBookAuthorDto / toBookDto (issue #46)', () => {
  it('serializes createdAt as ISO-8601 and keeps the rest of the row intact', () => {
    expect(toBookAuthorDto(authorRow())).toEqual({
      id: 'author-1',
      authorKey: 'OL26320A',
      name: 'J.R.R. Tolkien',
      sortName: null,
      monitored: true,
      path: null,
      qualityProfileId: null,
      createdAt: '2026-12-15T00:00:00.000Z',
    });
    expect(toBookDto(bookRow())).toEqual({
      id: 'book-1',
      authorId: 'author-1',
      title: 'The Hobbit',
      workKey: 'OL27482W',
      year: 1937,
      monitored: true,
      createdAt: '2026-12-15T00:00:00.000Z',
    });
  });
});

describe('toBookLibraryBookDto (issue #594)', () => {
  it('adds the cover and what is there', () => {
    const stats = { coverItemId: 'mi-1', coverVersion: null, hasFile: true, formats: ['epub'], missing: false };
    expect(toBookLibraryBookDto({ ...bookRow(), ...stats })).toEqual({
      ...toBookDto(bookRow()),
      coverUrl: mediaItemArtworkPath('mi-1'),
      hasFile: true,
      formats: ['epub'],
      missing: false,
    });
  });

  it('has no cover and no formats for a book without a file', () => {
    const stats = { coverItemId: null, coverVersion: null, hasFile: false, formats: null, missing: true };
    expect(toBookLibraryBookDto({ ...bookRow(), ...stats })).toMatchObject({
      coverUrl: null,
      formats: [],
      missing: true,
    });
  });
});

describe('bookCoverUrl (issue #591)', () => {
  const edition = (id: string, mediaItemId: string | null, mediaItemThumbKey: string | null) => ({
    id, mediaItemId, mediaItemThumbKey,
  });

  it('takes the first edition by id that has a picture, like the tiles', () => {
    const editions = [
      edition('c', 'item-c', 'thumb'),
      edition('b', 'item-b', 'thumb'),
      edition('a', 'item-a', null),
    ];
    expect(bookCoverUrl(editions)).toBe(mediaItemArtworkPath('item-b'));
  });

  it('has none when no edition has a picture', () => {
    expect(bookCoverUrl([edition('a', 'item-a', null), edition('b', null, null)])).toBeNull();
  });
});

describe('parseBookFileQualityOrNull', () => {
  it('validates the graded shape and nothing else', () => {
    expect(parseBookFileQualityOrNull({ format: 'mobi', gradedFrom: 'filename' })).toEqual({
      format: 'mobi',
      gradedFrom: 'filename',
    });
    expect(parseBookFileQualityOrNull(null)).toBeNull();
    expect(parseBookFileQualityOrNull('garbage')).toBeNull();
  });
});

/** A driver that records each query and answers with no rows. */
function recordingDb() {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

describe('books library store — the edition has-file rule (#639 review)', () => {
  it('offers upgrade candidates only for editions the rule says have a file', async () => {
    const { db, queries } = recordingDb();
    await createBooksLibraryStore(db).listUpgradeCandidateEditions();

    expect(queries).toHaveLength(1);
    // The candidate filter is the edition's has-file rule (#638) — with
    // the gone mark of the edition's library file (#639 review). A bare
    // "file_path is not null" would offer an edition whose file the
    // scanner marked gone (#637) as upgradeable, with nothing on disk.
    expect(queries[0]?.sql).toContain(
      '"book_editions"."media_item_id" is not null or ("book_editions"."file_path" is not null ' +
        'and not (exists (select 1 from library_files lf where lf.id = "book_editions"."library_file_id" ' +
        'and lf.gone_at is not null)))',
    );
  });
});
