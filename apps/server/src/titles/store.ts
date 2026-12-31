import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';
import { artistAlbumCover, artworkVersion, schema, type MediarrDb } from '@mediarr/db';
import {
  artistArtworkUrl,
  artworkUrl,
  authorPhotoUrl,
  backdropUrlsFor,
  mediaItemArtworkPath,
  type SearchTitleDto,
} from '@mediarr/shared';

/**
 * What a tile shows for titles that are already chosen: the newest ones on
 * Home (#587), the matches of a search (#588). Each method takes ids and
 * answers in no particular order, without the ids that no longer exist.
 */

const { mediaItems, tvSeries, tvSeasons, tvEpisodes, movies } = schema;
const { musicArtists, musicAlbums, bookAuthors, bookBooks, bookEditions } = schema;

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
}

/** The picture of a media-server item, or null when it has none. */
function itemArtwork(mediaItemId: string | null, thumbKey: string | null): string | null {
  return mediaItemId !== null && thumbKey !== null ? mediaItemArtworkPath(mediaItemId) : null;
}

export function createTitleStore(db: MediarrDb): TitleStore {
  /**
   * An episode's item with a backdrop, per series. Series have no item of
   * their own; every episode carries the show's picture (#586).
   */
  async function seriesBackdropItems(seriesIds: string[]) {
    if (seriesIds.length === 0) return new Map<string, never>();
    const rows = await db
      .selectDistinctOn([tvSeasons.seriesId], {
        seriesId: tvSeasons.seriesId,
        mediaItemId: mediaItems.id,
        mediaItemBackdropKey: mediaItems.backdropKey,
      })
      .from(tvSeasons)
      .innerJoin(tvEpisodes, eq(tvEpisodes.seasonId, tvSeasons.id))
      .innerJoin(mediaItems, eq(mediaItems.id, tvEpisodes.mediaItemId))
      .where(and(inArray(tvSeasons.seriesId, seriesIds), isNotNull(mediaItems.backdropKey)))
      .orderBy(asc(tvSeasons.seriesId), asc(tvSeasons.seasonNumber), asc(tvEpisodes.episodeNumber));
    return new Map(rows.map((row) => [row.seriesId, row]));
  }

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
      const items = await seriesBackdropItems(
        rows.filter((row) => row.backdropPath === null).map((row) => row.id),
      );
      return rows.map((row) => {
        const backdrop = backdropUrlsFor({
          backdropPath: row.backdropPath,
          mediaItemId: items.get(row.id)?.mediaItemId,
          mediaItemBackdropKey: items.get(row.id)?.mediaItemBackdropKey,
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
          mediaItemId: movies.mediaItemId,
          mediaItemBackdropKey: mediaItems.backdropKey,
          createdAt: movies.createdAt,
        })
        .from(movies)
        .leftJoin(mediaItems, eq(mediaItems.id, movies.mediaItemId))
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
          mediaItemId: musicArtists.mediaItemId,
          thumbKey: mediaItems.thumbKey,
          createdAt: musicArtists.createdAt,
        })
        .from(musicArtists)
        .leftJoin(mediaItems, eq(mediaItems.id, musicArtists.mediaItemId))
        .where(inArray(musicArtists.id, ids));
      return rows.map((row) => ({
        title: {
          kind: 'artist',
          id: row.id,
          tmdbId: null,
          title: row.name,
          year: null,
          creator: null,
          artworkUrl: artistArtworkUrl({
            ...row,
            mediaItemUrl: itemArtwork(row.mediaItemId, row.thumbKey),
          }),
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
          mediaItemId: musicAlbums.mediaItemId,
          thumbKey: mediaItems.thumbKey,
          createdAt: musicAlbums.createdAt,
        })
        .from(musicAlbums)
        .innerJoin(musicArtists, eq(musicArtists.id, musicAlbums.artistId))
        .leftJoin(mediaItems, eq(mediaItems.id, musicAlbums.mediaItemId))
        .where(inArray(musicAlbums.id, ids));
      return rows.map((row) => ({
        title: {
          kind: 'album',
          id: row.id,
          tmdbId: null,
          title: row.title,
          year: row.year,
          creator: row.artist,
          artworkUrl:
            artworkUrl('album', row.id, 'cover', row.artworkVersion) ??
            itemArtwork(row.mediaItemId, row.thumbKey),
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
      const [rows, covers] = await Promise.all([
        db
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
          .where(inArray(bookBooks.id, ids)),
        // Any edition with a picture will do; the order keeps the choice stable.
        db
          .selectDistinctOn([bookEditions.bookId], {
            bookId: bookEditions.bookId,
            mediaItemId: mediaItems.id,
          })
          .from(bookEditions)
          .innerJoin(mediaItems, eq(mediaItems.id, bookEditions.mediaItemId))
          .where(and(inArray(bookEditions.bookId, ids), isNotNull(mediaItems.thumbKey)))
          .orderBy(asc(bookEditions.bookId), asc(bookEditions.id)),
      ]);
      const coverItems = new Map(covers.map((cover) => [cover.bookId, cover.mediaItemId]));
      return rows.map((row) => {
        const coverItem = coverItems.get(row.id);
        return {
          title: {
            kind: 'book',
            id: row.id,
            tmdbId: null,
            title: row.title,
            year: row.year,
            creator: row.author,
            artworkUrl:
              artworkUrl('book', row.id, 'cover', row.coverVersion) ??
              (coverItem === undefined ? null : mediaItemArtworkPath(coverItem)),
            posterUrl: null,
          },
          createdAt: row.createdAt,
        };
      });
    },
  };
}
