import { eq, inArray, sql } from 'drizzle-orm';
import { artistAlbumCover, artworkVersion, schema, type MediarrDb } from '@mediarr/db';
import {
  artistArtworkUrl,
  artworkUrl,
  authorPhotoUrl,
  backdropUrlsFor,
  type SearchTitleDto,
} from '@mediarr/shared';

/**
 * What a tile shows for titles that are already chosen: the newest ones on
 * Home (#587), the matches of a search (#588). Each method takes ids and
 * answers in no particular order, without the ids that no longer exist.
 */

const {
  tvSeries,
  movies,
  musicArtists,
  musicAlbums,
  bookAuthors,
  bookBooks,
  audiobooks,
  audiobookAuthors,
  audiobookSeries,
} = schema;

export interface TitleRow<Kind extends SearchTitleDto['kind']> {
  title: SearchTitleDto & { kind: Kind };
  createdAt: Date;
}

/** Series and movies also carry what they need to be featured on Home. */
export interface VideoRow<Kind extends 'series' | 'movie'> extends TitleRow<Kind> {
  overview: string | null;
  backdropUrlLarge: string | null;
}

export interface TitleStore {
  series(ids: string[]): Promise<VideoRow<'series'>[]>;
  /** `quality` is the stored grade of the file, unchecked. */
  movies(ids: string[]): Promise<(VideoRow<'movie'> & { quality: unknown })[]>;
  artists(ids: string[]): Promise<TitleRow<'artist'>[]>;
  albums(ids: string[]): Promise<TitleRow<'album'>[]>;
  authors(ids: string[]): Promise<TitleRow<'author'>[]>;
  books(ids: string[]): Promise<TitleRow<'book'>[]>;
  audiobooks(ids: string[]): Promise<TitleRow<'audiobook'>[]>;
  audiobookAuthors(ids: string[]): Promise<TitleRow<'audiobookAuthor'>[]>;
  audiobookSeries(ids: string[]): Promise<TitleRow<'audiobookSeries'>[]>;
}

export function createTitleStore(db: MediarrDb): TitleStore {
  return {
    async series(ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select({
          id: tvSeries.id,
          tmdbId: tvSeries.tmdbId,
          title: tvSeries.title,
          overview: tvSeries.overview,
          posterUrl: tvSeries.posterUrl,
          coverVersion: artworkVersion('series', 'cover'),
          backdropVersion: artworkVersion('series', 'backdrop'),
          backdropPath: tvSeries.backdropPath,
          firstAiredAt: tvSeries.firstAiredAt,
          createdAt: tvSeries.createdAt,
        })
        .from(tvSeries)
        .where(inArray(tvSeries.id, ids));
      return rows.map((row) => {
        const backdrop = backdropUrlsFor({
          backdropPath: row.backdropPath,
          own: { kind: 'series', id: row.id, version: row.backdropVersion },
        });
        return {
          title: {
            kind: 'series',
            id: row.id,
            tmdbId: row.tmdbId,
            title: row.title,
            year: row.firstAiredAt?.getUTCFullYear() ?? null,
            creator: null,
            artworkUrl: backdrop.backdropUrl,
            posterUrl: row.posterUrl ?? artworkUrl('series', row.id, 'cover', row.coverVersion),
          },
          createdAt: row.createdAt,
          overview: row.overview,
          backdropUrlLarge: backdrop.backdropUrlLarge,
        };
      });
    },

    async movies(ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select({
          id: movies.id,
          tmdbId: movies.tmdbId,
          title: movies.title,
          overview: movies.overview,
          posterUrl: movies.posterUrl,
          coverVersion: artworkVersion('movie', 'cover'),
          backdropVersion: artworkVersion('movie', 'backdrop'),
          backdropPath: movies.backdropPath,
          year: movies.year,
          quality: movies.quality,
          createdAt: movies.createdAt,
        })
        .from(movies)
        .where(inArray(movies.id, ids));
      return rows.map((row) => {
        const backdrop = backdropUrlsFor({
          ...row,
          own: { kind: 'movie', id: row.id, version: row.backdropVersion },
        });
        return {
          title: {
            kind: 'movie',
            id: row.id,
            tmdbId: row.tmdbId,
            title: row.title,
            year: row.year,
            creator: null,
            artworkUrl: backdrop.backdropUrl,
            posterUrl: row.posterUrl ?? artworkUrl('movie', row.id, 'cover', row.coverVersion),
          },
          createdAt: row.createdAt,
          overview: row.overview,
          backdropUrlLarge: backdrop.backdropUrlLarge,
          quality: row.quality,
        };
      });
    },

    async artists(ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select({
          id: musicArtists.id,
          name: musicArtists.name,
          artworkVersion: artworkVersion('artist', 'cover'),
          albumCover: artistAlbumCover(),
          createdAt: musicArtists.createdAt,
        })
        .from(musicArtists)
        .where(inArray(musicArtists.id, ids));
      return rows.map((row) => ({
        title: {
          kind: 'artist',
          id: row.id,
          tmdbId: null,
          title: row.name,
          year: null,
          creator: null,
          artworkUrl: artistArtworkUrl(row),
          posterUrl: null,
        },
        createdAt: row.createdAt,
      }));
    },

    async albums(ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select({
          id: musicAlbums.id,
          title: musicAlbums.title,
          year: musicAlbums.year,
          artist: musicArtists.name,
          artworkVersion: artworkVersion('album', 'cover'),
          createdAt: musicAlbums.createdAt,
        })
        .from(musicAlbums)
        .innerJoin(musicArtists, eq(musicArtists.id, musicAlbums.artistId))
        .where(inArray(musicAlbums.id, ids));
      return rows.map((row) => ({
        title: {
          kind: 'album',
          id: row.id,
          tmdbId: null,
          title: row.title,
          year: row.year,
          creator: row.artist,
          artworkUrl: artworkUrl('album', row.id, 'cover', row.artworkVersion),
          posterUrl: null,
        },
        createdAt: row.createdAt,
      }));
    },

    async authors(ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select({
          id: bookAuthors.id,
          name: bookAuthors.name,
          authorKey: bookAuthors.authorKey,
          createdAt: bookAuthors.createdAt,
        })
        .from(bookAuthors)
        .where(inArray(bookAuthors.id, ids));
      return rows.map((row) => ({
        title: {
          kind: 'author',
          id: row.id,
          tmdbId: null,
          title: row.name,
          year: null,
          creator: null,
          artworkUrl: authorPhotoUrl(row.authorKey),
          posterUrl: null,
        },
        createdAt: row.createdAt,
      }));
    },

    async books(ids) {
      if (ids.length === 0) return [];
      const rows = await db
          .select({
            id: bookBooks.id,
            title: bookBooks.title,
            year: bookBooks.year,
            author: bookAuthors.name,
            coverVersion: artworkVersion('book', 'cover'),
            createdAt: bookBooks.createdAt,
          })
          .from(bookBooks)
          .innerJoin(bookAuthors, eq(bookAuthors.id, bookBooks.authorId))
          .where(inArray(bookBooks.id, ids));
      return rows.map((row) => ({
          title: {
            kind: 'book',
            id: row.id,
            tmdbId: null,
            title: row.title,
            year: row.year,
            creator: row.author,
            artworkUrl: artworkUrl('book', row.id, 'cover', row.coverVersion),
            posterUrl: null,
          },
          createdAt: row.createdAt,
      }));
    },

    async audiobooks(ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select({
          id: audiobooks.id,
          title: audiobooks.title,
          publishDate: audiobooks.publishDate,
          author: sql<string | null>`(
            select credit.name
            from audiobook_book_authors link
            join audiobook_authors credit on credit.id = link.author_id
            where link.book_id = ${audiobooks.id}
            order by link.position nulls last, credit.name
            limit 1
          )`,
          coverVersion: artworkVersion('audiobook', 'cover'),
          createdAt: audiobooks.createdAt,
        })
        .from(audiobooks)
        .where(inArray(audiobooks.id, ids));
      return rows.map((row) => ({
        title: {
          kind: 'audiobook',
          id: row.id,
          tmdbId: null,
          title: row.title,
          // The published year at the precision the providers report
          // (#596): a YYYY-MM-DD date answers it through its first
          // characters.
          year: row.publishDate === null ? null : Number(row.publishDate.slice(0, 4)),
          creator: row.author,
          // The cover Mediarr keeps (#410, #644) — the artwork table has
          // the audiobook kinds since #410 landed them.
          artworkUrl: artworkUrl('audiobook', row.id, 'cover', row.coverVersion),
          posterUrl: null,
        },
        createdAt: row.createdAt,
      }));
    },

    async audiobookAuthors(ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select({
          id: audiobookAuthors.id,
          name: audiobookAuthors.name,
          coverVersion: artworkVersion('audiobookAuthor', 'cover'),
          createdAt: audiobookAuthors.createdAt,
        })
        .from(audiobookAuthors)
        .where(inArray(audiobookAuthors.id, ids));
      return rows.map((row) => ({
        title: {
          kind: 'audiobookAuthor',
          id: row.id,
          tmdbId: null,
          title: row.name,
          year: null,
          creator: null,
          artworkUrl: artworkUrl('audiobookAuthor', row.id, 'cover', row.coverVersion),
          posterUrl: null,
        },
        createdAt: row.createdAt,
      }));
    },

    async audiobookSeries(ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select({
          id: audiobookSeries.id,
          name: audiobookSeries.name,
          createdAt: audiobookSeries.createdAt,
        })
        .from(audiobookSeries)
        .where(inArray(audiobookSeries.id, ids));
      return rows.map((row) => ({
        title: {
          kind: 'audiobookSeries',
          id: row.id,
          tmdbId: null,
          title: row.name,
          year: null,
          creator: null,
          artworkUrl: null,
          posterUrl: null,
        },
        createdAt: row.createdAt,
      }));
    },
  };
}
