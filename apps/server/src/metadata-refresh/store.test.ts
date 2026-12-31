/**
 * The ISBN refresh's collision rule and the daily scope's period bound are
 * decided in SQL — a unique constraint no fake can violate and a
 * date_trunc comparison no stub answers — so these need Postgres, as in CI
 * (#596 review: "the one for 1 needs the real SQL").
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import type { BookEditionMetadata } from '@mediarr/shared';
import {
  createBooksRefreshStore,
  runBooksMetadataRefresh,
  type BooksMetadataProvider,
} from '@mediarr/module-books';
import { createMovieRefreshStore } from '@mediarr/module-movies';
import { createMusicRefreshStore } from '@mediarr/module-music';
import { openTestDatabase } from '../library-scan/test-stores.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

/** A neutral books provider; the tests override only what they exercise. */
function booksProvider(overrides: Partial<BooksMetadataProvider> = {}): BooksMetadataProvider {
  return {
    searchBooks: async () => [],
    getAuthor: async () => null,
    getWork: async () => null,
    getWorkEditions: async () => [],
    getEdition: async () => null,
    getEditionByIsbn: async () => null,
    ...overrides,
  };
}

function editionMeta(publishDate: string | null, editionKey: string): BookEditionMetadata {
  return {
    editionKey,
    title: 'One Book',
    publishDate,
    publishers: [],
    isbn10: [],
    isbn13: [],
    coverImageUrl: null,
    workKey: null,
    authors: [],
  };
}

describe.skipIf(databaseUrl === undefined)('the books ISBN refresh in Postgres (#596 review)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
  }, 60_000);
  afterAll(() => database?.close());

  it('lets two files of one book share an ISBN without ending the run', async () => {
    const { db } = database;
    // What the import writes (#175): one book, and its epub and pdf as two
    // edition rows going by the SAME ISBN — reprints repeat ISBNs, and
    // nothing writes the editions' key column at import. The second row
    // used to take the key the first holds and violate
    // book_editions_edition_key_unique — a constraint violation, not a
    // provider error, so the whole run ended there, every day, and every
    // book after the collision never got a date.
    const [author] = await db
      .insert(schema.bookAuthors)
      .values({ name: 'E2E Collision Author' })
      .returning();
    const [colliding] = await db
      .insert(schema.bookBooks)
      .values({ authorId: author!.id, title: 'A Colliding Book' })
      .returning();
    const [epub, pdf] = await db
      .insert(schema.bookEditions)
      .values([
        { bookId: colliding!.id, isbn13: '9781234567890', format: 'epub' },
        { bookId: colliding!.id, isbn13: '9781234567890', format: 'pdf' },
      ])
      .returning();
    // A book AFTER the collision in title order — the run must reach past
    // it now.
    const [later] = await db
      .insert(schema.bookBooks)
      .values({ authorId: author!.id, title: 'Zed Later Book' })
      .returning();
    const [laterEdition] = await db
      .insert(schema.bookEditions)
      .values({ bookId: later!.id, isbn13: '9789999999991', format: 'epub' })
      .returning();

    // The provider answers both ISBN lookups with the SAME edition key —
    // the collision the review hit: one OpenLibrary edition, two files.
    const provider = booksProvider({
      getEditionByIsbn: async (isbn) =>
        isbn === '9781234567890'
          ? editionMeta('2020-06-15', 'OL33333M')
          : editionMeta('2021-07-20', 'OL44444M'),
      getEdition: async (editionKey) =>
        editionKey === 'OL33333M'
          ? editionMeta('2020-06-15', 'OL33333M')
          : editionKey === 'OL44444M'
            ? editionMeta('2021-07-20', 'OL44444M')
            : null,
    });
    const store = createBooksRefreshStore(db);

    const summary = await runBooksMetadataRefresh(store, provider);

    // The run completes — it does not end at the collision.
    expect(summary.endedReason).toBeUndefined();
    expect(summary.editionsScanned).toBe(3);
    expect(summary.editionsFailed).toBe(0);
    expect(summary.editionsUpdated).toBe(3);

    // Both colliding rows carry the date; exactly ONE holds the key and
    // the other keeps its null — the date alone is written when another
    // edition already holds the key.
    const rows = await db
      .select({
        id: schema.bookEditions.id,
        editionKey: schema.bookEditions.editionKey,
        publishDate: schema.bookEditions.publishDate,
        publishPrecision: schema.bookEditions.publishPrecision,
      })
      .from(schema.bookEditions)
      .where(inArray(schema.bookEditions.id, [epub!.id, pdf!.id, laterEdition!.id]))
      .orderBy(asc(schema.bookEditions.id));
    const keyHolders = rows.filter((row) => row.editionKey !== null);
    expect(keyHolders).toHaveLength(2); // one collision row + the later book
    expect(rows.every((row) => row.publishPrecision === 'day')).toBe(true);
    const collisionRow = (id: string) => rows.find((row) => row.id === id);
    expect(
      [collisionRow(epub!.id), collisionRow(pdf!.id)].every(
        (row) => row?.publishDate === '2020-06-15',
      ),
    ).toBe(true);
    expect(collisionRow(laterEdition!.id)?.publishDate).toBe('2021-07-20');

    // A second run ends at no place either: the row that took the key is
    // fetched by it, the other still goes by the ISBN and takes the date
    // alone — the review's "a second run ends at the same place" is gone.
    const second = await runBooksMetadataRefresh(store, provider);
    expect(second.endedReason).toBeUndefined();
    const afterSecond = await db
      .select({
        id: schema.bookEditions.id,
        editionKey: schema.bookEditions.editionKey,
        publishDate: schema.bookEditions.publishDate,
      })
      .from(schema.bookEditions)
      .where(inArray(schema.bookEditions.id, [epub!.id, pdf!.id, laterEdition!.id]));
    expect(afterSecond.filter((row) => row.editionKey !== null)).toHaveLength(2);
    expect(afterSecond.every((row) => row.publishDate !== null)).toBe(true);
    // The key holder is the same row as before — the second write did not
    // move the key.
    const holderBefore = keyHolders.find((row) =>
      [epub!.id, pdf!.id].includes(row.id),
    )?.id;
    const holderAfter = afterSecond.find((row) =>
      [epub!.id, pdf!.id].includes(row.id) && row.editionKey === 'OL33333M',
    )?.id;
    expect(holderAfter).toBe(holderBefore);
  });

  it('guards the ISBN write when the edition was re-matched mid-run', async () => {
    // The existing re-match guard survives the collision rule: an edition
    // that no longer carries the ISBN is not written, key or date.
    const { db } = database;
    const [author] = await db
      .insert(schema.bookAuthors)
      .values({ name: 'E2E Guard Author' })
      .returning();
    const [book] = await db
      .insert(schema.bookBooks)
      .values({ authorId: author!.id, title: 'Guarded Book' })
      .returning();
    const [edition] = await db
      .insert(schema.bookEditions)
      .values({ bookId: book!.id, isbn13: '9780000000002', format: 'epub' })
      .returning();
    const store = createBooksRefreshStore(db);

    // The ISBN moved away before the write lands (a re-import corrected
    // it): the lookup answers, the store declines, and nothing is written.
    const updated = await store.updateEditionByIsbnMatch(edition!.id, '9780000000009', {
      editionKey: 'OL99999M',
      publishDate: '2020-01-01',
      publishPrecision: 'day',
    });
    expect(updated).toBe(false);
    const [row] = await db
      .select({
        editionKey: schema.bookEditions.editionKey,
        publishDate: schema.bookEditions.publishDate,
      })
      .from(schema.bookEditions)
      .where(eq(schema.bookEditions.id, edition!.id));
    expect(row).toEqual({ editionKey: null, publishDate: null });
  });
});

describe.skipIf(databaseUrl === undefined)('the daily scope in Postgres (#596 review)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
  }, 60_000);
  afterAll(() => database?.close());

  it('keeps a year-precision album in the daily scope until its year is over', async () => {
    const { db } = database;
    const [artist] = await db
      .insert(schema.musicArtists)
      .values({ name: 'E2E Scope Artist' })
      .returning();
    async function album(title: string, date: string | null, precision: string | null) {
      const [row] = await db
        .insert(schema.musicAlbums)
        .values({
          artistId: artist!.id,
          title,
          releaseGroupId: `rg-${title}`,
          firstReleaseDate: date,
          firstReleasePrecision: precision,
        })
        .returning();
      return row!.id;
    }
    // The review's exact case: an album announced for "2027" sits as
    // 2027-01-01 at year precision — from January 15 on it is out of the
    // daily scope under a first-day comparison, so the full date is never
    // fetched when it is announced.
    const announced = await album('Announced 2027', '2027-01-01', 'year');
    const month = await album('Announced Feb 2027', '2027-02-01', 'month');
    const oldYear = await album('Old 2026', '2026-01-01', 'year');
    const recentDay = await album('Recent Day', '2027-01-05', 'day');
    const oldDay = await album('Old Day', '2027-01-01', 'day');
    const dateless = await album('Dateless', null, null);

    const store = createMusicRefreshStore(db);
    // January 15, 2027's daily run: the cutoff is two weeks back.
    const inScope = (await store.listAlbumsWithReleaseGroup('2027-01-02')).map((row) => row.id);
    expect(inScope).toContain(announced); // the period end is 2027-12-31
    expect(inScope).toContain(month); // …and 2027-02-28 for the month
    expect(inScope).toContain(recentDay);
    expect(inScope).toContain(dateless);
    expect(inScope).not.toContain(oldYear); // its year is over
    expect(inScope).not.toContain(oldDay); // a real past day

    // After the year is over, both imprecise titles wait for the full
    // sweep — the cutoff past their period ends.
    const later = (await store.listAlbumsWithReleaseGroup('2028-01-01')).map((row) => row.id);
    expect(later).not.toContain(announced);
    expect(later).not.toContain(month);

    // The last day of the period is still in scope — the bound is the
    // period's END, inclusive.
    const atYearEnd = (await store.listAlbumsWithReleaseGroup('2027-12-31')).map((row) => row.id);
    expect(atYearEnd).toContain(announced);
    // A full sweep asks for everything, cutoff or no cutoff.
    expect((await store.listAlbumsWithReleaseGroup()).map((row) => row.id)).toContain(announced);
  });

  it('bounds the books lists the same way — editions and work-level dates', async () => {
    const { db } = database;
    const [author] = await db
      .insert(schema.bookAuthors)
      .values({ name: 'E2E Scope Book Author' })
      .returning();
    // An edition the library knows by ISBN only — the import's shape.
    const [imported] = await db
      .insert(schema.bookBooks)
      .values({ authorId: author!.id, title: 'Scope Imported' })
      .returning();
    const [edition] = await db
      .insert(schema.bookEditions)
      .values({
        bookId: imported!.id,
        isbn13: '9781111111117',
        publishDate: '2027-01-01',
        publishPrecision: 'year',
      })
      .returning();
    // A tracked book `add_book` created — the work-level date.
    const [tracked] = await db
      .insert(schema.bookBooks)
      .values({
        authorId: author!.id,
        title: 'Scope Tracked',
        workKey: 'OL77777W',
        publishDate: '2027-03-01',
        publishPrecision: 'month',
      })
      .returning();

    const store = createBooksRefreshStore(db);
    // January 15, 2027's daily run: the year-precision edition's period
    // reaches 2027-12-31 and the month-precision book's to 2027-03-31 —
    // both are still worth a daily look.
    const editions = await store.listEditionsWithoutKeyButWithIsbn('2027-01-02');
    expect(editions.map((row) => row.id)).toContain(edition!.id);
    const books = await store.listBooksWithoutEditions('2027-01-02');
    expect(books.map((row) => row.id)).toContain(tracked!.id);

    // Past the periods' ends, both wait for the full sweep.
    const laterEditions = await store.listEditionsWithoutKeyButWithIsbn('2028-01-01');
    expect(laterEditions.map((row) => row.id)).not.toContain(edition!.id);
    const laterBooks = await store.listBooksWithoutEditions('2027-04-01');
    expect(laterBooks.map((row) => row.id)).not.toContain(tracked!.id);
    // The month-precision book is in scope up to and including its
    // month's last day.
    const atMonthEnd = await store.listBooksWithoutEditions('2027-03-31');
    expect(atMonthEnd.map((row) => row.id)).toContain(tracked!.id);
  });
});

describe.skipIf(databaseUrl === undefined)('the refresh after a library scan in Postgres', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
  }, 60_000);
  afterAll(() => database?.close());

  it('takes only the movies that have an id and no details at all', async () => {
    const { db } = database;
    await db.insert(schema.movies).values([
      { title: 'New', tmdbId: 1 },
      { title: 'Described', tmdbId: 2, overview: 'Text' },
      { title: 'Has a poster', tmdbId: 3, posterUrl: 'https://image.example/a.jpg' },
      { title: 'Has a backdrop', tmdbId: 4, backdropPath: '/a.jpg' },
      { title: 'Unknown to TMDB' },
    ]);
    const store = createMovieRefreshStore(db);
    const idsOf = async (options?: { withoutDetails?: boolean }) =>
      (await store.listIdentifiedMovies(options)).map(({ tmdbId }) => tmdbId).sort();
    expect(await idsOf({ withoutDetails: true })).toEqual([1]);
    expect(await idsOf()).toEqual([1, 2, 3, 4]);
  });

  it('takes the albums in the order they were added, each of them once', async () => {
    const { db } = database;
    const [artist] = await db.insert(schema.musicArtists).values({ name: 'Artist' }).returning();
    const at = (time: string) => sql`${`2026-06-01 ${time}+00`}::timestamptz`;
    const album = { artistId: artist!.id };
    await db.insert(schema.musicAlbums).values([
      { ...album, title: 'Before', createdAt: at('10:00:00') },
      // The same millisecond, and then the very same time.
      { ...album, title: 'First', createdAt: at('12:00:00.000001') },
      { ...album, title: 'Second', releaseGroupId: 'g2', createdAt: at('12:00:00.000002') },
      { ...album, title: 'Third', releaseGroupId: 'g3', createdAt: at('12:00:00.000003') },
      { ...album, title: 'Fourth', createdAt: at('12:00:00.000003') },
      {
        ...{ ...album, title: 'Dated', releaseGroupId: 'g5', createdAt: at('13:00:00') },
        firstReleaseDate: '1999-01-01',
      },
    ]);
    const store = createMusicRefreshStore(db);
    const titles = new Map(
      (await db.select().from(schema.musicAlbums)).map(({ id, title }) => [id, title]),
    );
    const found: string[] = [];
    const ids: string[] = [];
    let cursor = {
      createdAt: '2026-06-01T11:00:00.000Z',
      id: '00000000-0000-0000-0000-000000000000',
    };
    for (;;) {
      const page = await store.listAddedAlbums(cursor, 1);
      if (page.length === 0) break;
      cursor = page[0]!;
      ids.push(cursor.id);
      found.push(titles.get(cursor.id)!);
    }
    expect(found.slice(0, 2)).toEqual(['First', 'Second']);
    expect(found.slice(2, 4).sort()).toEqual(['Fourth', 'Third']);
    expect(found.slice(4)).toEqual(['Dated']);

    const unmatched = await store.listAlbumsWithoutReleaseGroup(ids);
    expect(unmatched.map(({ title }) => title)).toEqual(['First', 'Fourth']);
    // Not the one that has its date already.
    const undated = await store.listAlbumsWithReleaseGroup(undefined, ids);
    expect(undated.map(({ releaseGroupId }) => releaseGroupId)).toEqual(['g2', 'g3']);
    // The other runs go on asking for all of them.
    expect(await store.listAlbumsWithoutReleaseGroup()).toHaveLength(3);
    expect(await store.listAlbumsWithReleaseGroup()).toHaveLength(3);
  });
});
