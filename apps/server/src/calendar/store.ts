import { and, eq, gte, lte, notExists, or, sql } from 'drizzle-orm';
import { artworkVersion, schema, type MediarrDb } from '@mediarr/db';
import { createTvCalendarStore, type TvCalendarEpisodeRow } from '@mediarr/module-tv';
import { movieHasFile } from '@mediarr/module-movies';
import { albumHasFile, missingAlbums } from '@mediarr/module-music';
import { editionHasFile, missingBooks } from '@mediarr/module-books';
import { createModuleVisibilityStore } from '../modules/visibility.js';
import type {
  CalendarBookRow,
  CalendarBookWorkRow,
  CalendarMovieRow,
  CalendarMusicRow,
} from './items.js';

/**
 * The cross-module calendar's queries (#596): one per media type, each
 * selecting the rows the item mappers in items.ts turn into calendar
 * entries. TV rides the TV module's own calendar store, so the TV half of
 * the list is the TV route's population by construction; the other three
 * select the stored release dates plus the module rules as per-row
 * booleans — the has-file and missing rules (#638, #510) come from the
 * modules as SQL, never copied here.
 *
 * Window bounds are YYYY-MM-DD strings: the date columns store bare days,
 * and the postgres-js driver rejects Date parameters (the stats store hit
 * this, #261) — day bounds are what a date column compares against anyway.
 */

/** The per-type read surfaces the calendar service composes. */
export interface CalendarItemSource {
  /** The TV route's own episode population (#102), window-bounded. */
  listTvEpisodesInWindow(start: Date, end: Date): Promise<TvCalendarEpisodeRow[]>;
  /** Movies with any of their three release dates in the window. */
  listCalendarMovies(startDay: string, endDay: string): Promise<CalendarMovieRow[]>;
  /** Albums whose day-precision release date falls in the window. */
  listCalendarAlbums(startDay: string, endDay: string): Promise<CalendarMusicRow[]>;
  /** Editions whose day-precision publish date falls in the window. */
  listCalendarEditions(startDay: string, endDay: string): Promise<CalendarBookRow[]>;
  /**
   * Books without any edition row whose work-level publish date falls in
   * the window (#596 review): the date the metadata refresh stored on the
   * book itself, for the books `add_book` creates before an edition arrives.
   */
  listCalendarBooksWithoutEditions(startDay: string, endDay: string): Promise<CalendarBookWorkRow[]>;
  /** The hidden-module list (#166); the calendar drops those types. */
  getHiddenModules(): Promise<string[]>;
}

export function createCalendarStore(db: MediarrDb): CalendarItemSource {
  const tv = createTvCalendarStore(db);
  const movies = schema.movies;
  const albums = schema.musicAlbums;
  const editions = schema.bookEditions;
  const visibility = createModuleVisibilityStore(db);

  return {
    listTvEpisodesInWindow(start, end) {
      return tv.listEpisodesInWindow(start, end);
    },

    async listCalendarMovies(startDay, endDay) {
      return db
        .select({
          id: movies.id,
          title: movies.title,
          posterUrl: movies.posterUrl,
          coverVersion: artworkVersion('movie', 'cover'),
          monitored: movies.monitored,
          theatricalReleaseDate: movies.theatricalReleaseDate,
          digitalReleaseDate: movies.digitalReleaseDate,
          physicalReleaseDate: movies.physicalReleaseDate,
          year: movies.year,
          // The has-file rule as a per-row boolean (#638), like the other
          // three types — the modules' SQL, never a copy here.
          hasFile: sql<boolean>`${movieHasFile()}`,
        })
        .from(movies)
        .where(
          // A movie qualifies on any of its three dates landing in the
          // window; the item mapper re-checks the date it actually places
          // the movie on, so the over-fetch costs rows, never correctness.
          or(
            and(gte(movies.theatricalReleaseDate, startDay), lte(movies.theatricalReleaseDate, endDay)),
            and(gte(movies.digitalReleaseDate, startDay), lte(movies.digitalReleaseDate, endDay)),
            and(gte(movies.physicalReleaseDate, startDay), lte(movies.physicalReleaseDate, endDay)),
          ),
        );
    },

    async listCalendarAlbums(startDay, endDay) {
      return db
        .select({
          id: albums.id,
          title: albums.title,
          artistName: schema.musicArtists.name,
          firstReleaseDate: albums.firstReleaseDate,
          firstReleasePrecision: albums.firstReleasePrecision,
          // The module rules as per-row booleans: #638's has-file rule at
          // the album level, #510's missing-album rule.
          hasFile: sql<boolean>`${albumHasFile(db)}`,
          missing: sql<boolean>`${missingAlbums(db)}`,
        })
        .from(albums)
        .innerJoin(schema.musicArtists, eq(schema.musicArtists.id, albums.artistId))
        .where(
          and(
            // The calendar places only a date known to the day (#596): a
            // month or year stays out of the list rather than landing on
            // the first of its month.
            eq(albums.firstReleasePrecision, 'day'),
            gte(albums.firstReleaseDate, startDay),
            lte(albums.firstReleaseDate, endDay),
          ),
        );
    },

    async listCalendarEditions(startDay, endDay) {
      return db
        .select({
          editionId: editions.id,
          bookId: editions.bookId,
          title: schema.bookBooks.title,
          authorName: schema.bookAuthors.name,
          publishDate: editions.publishDate,
          publishPrecision: editions.publishPrecision,
          hasFile: sql<boolean>`${editionHasFile()}`,
          missing: sql<boolean>`${missingBooks(db)}`,
        })
        .from(editions)
        .innerJoin(schema.bookBooks, eq(schema.bookBooks.id, editions.bookId))
        .innerJoin(schema.bookAuthors, eq(schema.bookAuthors.id, schema.bookBooks.authorId))
        .where(
          and(
            eq(editions.publishPrecision, 'day'),
            gte(editions.publishDate, startDay),
            lte(editions.publishDate, endDay),
          ),
        );
    },

    async listCalendarBooksWithoutEditions(startDay, endDay) {
      const books = schema.bookBooks;
      return db
        .select({
          bookId: books.id,
          title: books.title,
          authorName: schema.bookAuthors.name,
          publishDate: books.publishDate,
          publishPrecision: books.publishPrecision,
          // The module's missing-book rule (#510) at the book level: for a
          // book without editions it reduces to "tracked", since no edition
          // can hold a file — the rule is the module's SQL, never copied.
          missing: sql<boolean>`${missingBooks(db)}`,
        })
        .from(books)
        .innerJoin(schema.bookAuthors, eq(schema.bookAuthors.id, books.authorId))
        .where(
          and(
            eq(books.publishPrecision, 'day'),
            gte(books.publishDate, startDay),
            lte(books.publishDate, endDay),
            // A book that carries editions is answered by the edition-level
            // query; the work-level entry is for the books without one
            // (#596 review), so the two never place the same book twice.
            notExists(
              db
                .select({ editionId: schema.bookEditions.id })
                .from(schema.bookEditions)
                .where(eq(schema.bookEditions.bookId, books.id)),
            ),
          ),
        );
    },

    getHiddenModules() {
      return visibility.getHidden();
    },
  };
}