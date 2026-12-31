import { z } from 'zod';
import { and, asc, eq, isNotNull, not } from 'drizzle-orm';
import { artworkVersion, containsText, onPage, schema, type MediarrDb } from '@mediarr/db';
import { MOVIE_FILE_QUALITY, QUALITY, artworkUrl, backdropUrlsFor } from '@mediarr/shared';
import { movieHasFile } from './has-file.js';
import { movieIsReleased, movieReleased } from './release.js';
import type {
  ListQuery,
  MovieCollectionDto,
  MovieCollectionMemberDto,
  MovieDto,
  MovieFileQuality,
  MovieLibraryDetailDto,
  MovieLibraryItemDto,
  TvQuality,
} from '@mediarr/shared';

/**
 * Query surface the module router's library views (issues #36–#38) need:
 * the missing-movie list, the wanted/upgrade-candidate inputs, the
 * collection grouping and the library grid/detail surfaces. Kept
 * interface-first so the routes are testable without a live Postgres —
 * same pattern as the TV calendar store (#102).
 */

/** A movies row in full MOVIE_DTO shape; quality stays unknown until serialized. */
export interface MovieLibraryRow {
  id: string;
  tmdbId: number | null;
  title: string;
  sortTitle: string | null;
  overview: string | null;
  posterUrl: string | null;
  /** Bare TMDB backdrop path (#586); null until the refresh fills it. */
  backdropPath: string | null;
  year: number | null;
  /**
   * Cinema/digital/physical release dates for the release-date country
   * (#519); YYYY-MM-DD, null until the refresh fills them. The released
   * rule's inputs — `released` derives from them at serialization.
   */
  theatricalReleaseDate: string | null;
  digitalReleaseDate: string | null;
  physicalReleaseDate: string | null;
  monitored: boolean;
  path: string | null;
  /** Quality profile (issue #37); null → the default profile. */
  qualityProfileId: string | null;
  mediaItemId: string | null;
  /**
   * The linked media item's synced backdrop key (#586 review): gates the
   * proxy backdrop URLs — a linked item without one answers null instead of
   * a URL the web only learns is broken from a failed picture. Null when
   * the movie has no linked item or the item reports no backdrop.
   */
  mediaItemBackdropKey: string | null;
  /** The pictures from the movie's folder (#644), for what TMDB has none of. */
  coverVersion: string | null;
  backdropVersion: string | null;
  filePath: string | null;
  /** The jsonb slot: anything until it validates as MOVIE_FILE_QUALITY. */
  quality: unknown;
  createdAt: Date;
}

/**
 * A library grid row (#38): the full movie row plus its quality-profile
 * name join. Named "grid" to keep the display join off the base row the
 * wanted/re-grade logic consumes.
 */
export interface MovieGridRow extends MovieLibraryRow {
  /** Null when the movie falls back to the default profile. */
  qualityProfileName: string | null;
}

/** A detail row (#38): the base row plus profile and collection joins. */
export interface MovieDetailRow extends MovieLibraryRow {
  qualityProfileName: string | null;
  /** All three are null for stand-alone movies (no franchise membership). */
  collectionId: string | null;
  collectionName: string | null;
  collectionMonitored: boolean | null;
}

/**
 * A movie quality-profile row as the module sees it for grading (#37):
 * the jsonb allow-list is validated at the store boundary, so the grading
 * logic downstream never sees raw jsonb.
 */
export interface MovieQualityProfileRow {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: TvQuality[];
  upgradeAllowed: boolean;
}

/** A member movie inside a collection view — display plus file state. */
export interface MovieCollectionMemberRow {
  id: string;
  tmdbId: number | null;
  title: string;
  year: number | null;
  posterUrl: string | null;
  monitored: boolean;
  filePath: string | null;
}

/** A collection row with its members attached. */
export interface MovieCollectionRowWithMovies {
  id: string;
  tmdbId: number;
  name: string;
  monitored: boolean;
  movies: MovieCollectionMemberRow[];
}

export interface MovieLibraryStore {
  /**
   * Monitored movies without a file that count as released (#519) — the
   * movie counterpart of the TV missing view (#102). The released rule
   * (release.ts) is the temporal predicate: an unreleased movie is not
   * missing yet. Searches here and below look at the title.
   */
  listMissingMovies(query?: ListQuery): Promise<MovieLibraryRow[]>;
  /** How many movies listMissingMovies finds across all pages. */
  countMissingMovies(q?: string): Promise<number>;
  /**
   * Monitored movies WITH a file — the re-grade/upgrade-candidate input
   * (#37). The caller grades against the movie's effective profile; this
   * query itself makes no quality judgement, so it cannot page either.
   */
  listMoviesWithFile(q?: string): Promise<MovieLibraryRow[]>;
  /**
   * Every tracked movie with its profile join — the library grid (#38).
   * Unmonitored movies are included: the grid shows the whole library and
   * the monitoring state renders per card.
   */
  listMovies(query?: ListQuery): Promise<MovieGridRow[]>;
  /** How many movies listMovies finds across all pages. */
  countMovies(q?: string): Promise<number>;
  /** One movie with profile + collection joins (#38); null when absent. */
  getMovie(id: string): Promise<MovieDetailRow | null>;
  /** Every quality profile (#37); the allow-lists are validated here. */
  listQualityProfiles(): Promise<MovieQualityProfileRow[]>;
  /** Every collection ordered by name, members ordered by title under it. */
  listCollections(): Promise<MovieCollectionRowWithMovies[]>;
}

/**
 * Serializes the jsonb quality slot: a value that doesn't validate as
 * MOVIE_FILE_QUALITY is ungraded (null), never passed through as garbage —
 * the same rule the TV calendar serializer pins for its quality slot.
 */
export function parseMovieFileQualityOrNull(value: unknown): MovieFileQuality | null {
  const graded = MOVIE_FILE_QUALITY.safeParse(value);
  return graded.success ? graded.data : null;
}

const posterOf = (row: Pick<MovieLibraryRow, 'id' | 'posterUrl' | 'coverVersion'>) =>
  row.posterUrl ?? artworkUrl('movie', row.id, 'cover', row.coverVersion);
const backdropsOf = (
  row: Pick<
    MovieLibraryRow,
    'id' | 'backdropPath' | 'mediaItemId' | 'mediaItemBackdropKey' | 'backdropVersion'
  >,
) => backdropUrlsFor({ ...row, own: { kind: 'movie', id: row.id, version: row.backdropVersion } });

export function toMovieDto(row: MovieLibraryRow): MovieDto {
  return {
    id: row.id,
    tmdbId: row.tmdbId,
    title: row.title,
    sortTitle: row.sortTitle,
    overview: row.overview,
    posterUrl: posterOf(row),
    // Wide artwork (#586): TMDB path when stored, the media-server
    // backdrop through the proxy when the linked item has one recorded,
    // null when there is neither.
    ...backdropsOf(row),
    year: row.year,
    // Release dates (#519): the stored country dates plus the rule's
    // answer — computed here, so clients never re-derive the rule.
    theatricalReleaseDate: row.theatricalReleaseDate,
    digitalReleaseDate: row.digitalReleaseDate,
    physicalReleaseDate: row.physicalReleaseDate,
    released: movieIsReleased(row, new Date()),
    monitored: row.monitored,
    path: row.path,
    qualityProfileId: row.qualityProfileId,
    mediaItemId: row.mediaItemId,
    filePath: row.filePath,
    quality: parseMovieFileQualityOrNull(row.quality),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Serializes a grid row (#38) into the shared grid-item DTO shape. */
export function toMovieGridItemDto(row: MovieGridRow): MovieLibraryItemDto {
  return {
    id: row.id,
    title: row.title,
    tmdbId: row.tmdbId,
    year: row.year,
    posterUrl: posterOf(row),
    ...backdropsOf(row),
    monitored: row.monitored,
    qualityProfileId: row.qualityProfileId,
    qualityProfileName: row.qualityProfileName,
    filePath: row.filePath,
    released: movieIsReleased(row, new Date()),
    quality: parseMovieFileQualityOrNull(row.quality),
  };
}

/** Serializes a detail row (#38): the full movie DTO plus display joins. */
export function toMovieDetailDto(row: MovieDetailRow): MovieLibraryDetailDto {
  return {
    ...toMovieDto(row),
    qualityProfileName: row.qualityProfileName,
    collectionId: row.collectionId,
    collectionName: row.collectionName,
    collectionMonitored: row.collectionMonitored,
  };
}

export function toCollectionMemberDto(row: MovieCollectionMemberRow): MovieCollectionMemberDto {
  return { ...row };
}

export function toMovieCollectionDto(row: MovieCollectionRowWithMovies): MovieCollectionDto {
  return {
    id: row.id,
    tmdbId: row.tmdbId,
    name: row.name,
    monitored: row.monitored,
    movies: row.movies.map(toCollectionMemberDto),
  };
}

const MOVIE_COLUMNS = {
  id: schema.movies.id,
  tmdbId: schema.movies.tmdbId,
  title: schema.movies.title,
  sortTitle: schema.movies.sortTitle,
  overview: schema.movies.overview,
  posterUrl: schema.movies.posterUrl,
  coverVersion: artworkVersion('movie', 'cover'),
  backdropPath: schema.movies.backdropPath,
  backdropVersion: artworkVersion('movie', 'backdrop'),
  year: schema.movies.year,
  theatricalReleaseDate: schema.movies.theatricalReleaseDate,
  digitalReleaseDate: schema.movies.digitalReleaseDate,
  physicalReleaseDate: schema.movies.physicalReleaseDate,
  monitored: schema.movies.monitored,
  path: schema.movies.path,
  qualityProfileId: schema.movies.qualityProfileId,
  mediaItemId: schema.movies.mediaItemId,
  filePath: schema.movies.filePath,
  quality: schema.movies.quality,
  createdAt: schema.movies.createdAt,
} as const;

const MEMBER_COLUMNS = {
  id: schema.movies.id,
  tmdbId: schema.movies.tmdbId,
  title: schema.movies.title,
  year: schema.movies.year,
  posterUrl: schema.movies.posterUrl,
  coverVersion: artworkVersion('movie', 'cover'),
  monitored: schema.movies.monitored,
  filePath: schema.movies.filePath,
  collectionId: schema.movies.collectionId,
} as const;

// The id settles ties between remakes that share a title, so paging never
// repeats or skips one.
const MOVIE_ORDER = [asc(schema.movies.title), asc(schema.movies.id)];

function isMissing(q?: string) {
  return and(
    eq(schema.movies.monitored, true),
    // No file linked — the has-file rule (#638) inverted.
    not(movieHasFile()),
    // Unreleased movies are not missing (#519): the same released rule
    // the statistics and the wanted sweep count with.
    movieReleased(new Date()),
    containsText(q, schema.movies.title),
  );
}

export function createMovieLibraryStore(db: MediarrDb): MovieLibraryStore {
  return {
    async listMissingMovies(query = {}) {
      return onPage(
        db
          .select({ ...MOVIE_COLUMNS, mediaItemBackdropKey: schema.mediaItems.backdropKey })
          .from(schema.movies)
          .leftJoin(schema.mediaItems, eq(schema.movies.mediaItemId, schema.mediaItems.id))
          .where(isMissing(query.q))
          .orderBy(...MOVIE_ORDER)
          .$dynamic(),
        query,
      );
    },

    async countMissingMovies(q) {
      return db.$count(schema.movies, isMissing(q));
    },

    async listMoviesWithFile(q) {
      return db
        .select({ ...MOVIE_COLUMNS, mediaItemBackdropKey: schema.mediaItems.backdropKey })
        .from(schema.movies)
        .leftJoin(schema.mediaItems, eq(schema.movies.mediaItemId, schema.mediaItems.id))
        .where(
          and(
            eq(schema.movies.monitored, true),
            // The complement of isMissing: the has-file rule (#638) itself,
            // so a linked movie without a recorded path stays visible here
            // instead of falling out of both lists.
            movieHasFile(),
            containsText(q, schema.movies.title),
          ),
        )
        .orderBy(...MOVIE_ORDER);
    },

    async listMovies(query = {}) {
      // Title order matches the TV series grid (#123); the web UI owns any
      // further display ordering.
      return onPage(
        db
          .select({
            ...MOVIE_COLUMNS,
            qualityProfileName: schema.qualityProfiles.name,
            mediaItemBackdropKey: schema.mediaItems.backdropKey,
          })
          .from(schema.movies)
          // The shared profile table (#205): the join also pins the module,
          // so a cross-module id can never surface another module's name.
          .leftJoin(
            schema.qualityProfiles,
            and(
              eq(schema.movies.qualityProfileId, schema.qualityProfiles.id),
              eq(schema.qualityProfiles.module, 'movies'),
            ),
          )
          // The linked item's backdrop key gates the proxy URLs (#586
          // review); the left join keeps unlinked movies at a null key.
          .leftJoin(schema.mediaItems, eq(schema.movies.mediaItemId, schema.mediaItems.id))
          .where(containsText(query.q, schema.movies.title))
          .orderBy(...MOVIE_ORDER)
          .$dynamic(),
        query,
      );
    },

    async countMovies(q) {
      return db.$count(schema.movies, containsText(q, schema.movies.title));
    },

    async getMovie(id) {
      const [row] = await db
        .select({
          ...MOVIE_COLUMNS,
          qualityProfileName: schema.qualityProfiles.name,
          collectionId: schema.movieCollections.id,
          collectionName: schema.movieCollections.name,
          collectionMonitored: schema.movieCollections.monitored,
          mediaItemBackdropKey: schema.mediaItems.backdropKey,
        })
        .from(schema.movies)
        .leftJoin(
          schema.qualityProfiles,
          and(
            eq(schema.movies.qualityProfileId, schema.qualityProfiles.id),
            eq(schema.qualityProfiles.module, 'movies'),
          ),
        )
        .leftJoin(
          schema.movieCollections,
          eq(schema.movies.collectionId, schema.movieCollections.id),
        )
        // The linked item's backdrop key gates the proxy URLs (#586 review).
        .leftJoin(schema.mediaItems, eq(schema.movies.mediaItemId, schema.mediaItems.id))
        .where(eq(schema.movies.id, id))
        .limit(1);
      return row ?? null;
    },

    async listQualityProfiles() {
      const rows = await db
        .select()
        .from(schema.qualityProfiles)
        .where(eq(schema.qualityProfiles.module, 'movies'));
      return rows.map((row) => {
        // Stored rows are always written by the profile service, so a
        // failure here means data corruption, not user error (same stance
        // as the server-side profile service's toDto).
        const parsed = z.array(QUALITY).safeParse(row.qualities);
        if (!parsed.success) {
          throw new Error(`Movie quality profile ${row.id} has invalid stored qualities`);
        }
        return {
          id: row.id,
          name: row.name,
          isDefault: row.isDefault,
          qualities: parsed.data,
          upgradeAllowed: row.upgradeAllowed,
        };
      });
    },

    async listCollections() {
      const collections = await db
        .select({
          id: schema.movieCollections.id,
          tmdbId: schema.movieCollections.tmdbId,
          name: schema.movieCollections.name,
          monitored: schema.movieCollections.monitored,
        })
        .from(schema.movieCollections)
        .orderBy(asc(schema.movieCollections.name));
      const members = await db
        .select(MEMBER_COLUMNS)
        .from(schema.movies)
        .where(isNotNull(schema.movies.collectionId))
        .orderBy(asc(schema.movies.title));
      const byCollection = new Map<string, MovieCollectionMemberRow[]>();
      for (const member of members) {
        const collectionId = member.collectionId;
        if (collectionId === null) continue;
        const list = byCollection.get(collectionId) ?? [];
        list.push({
          id: member.id,
          tmdbId: member.tmdbId,
          title: member.title,
          year: member.year,
          posterUrl: posterOf(member),
          monitored: member.monitored,
          filePath: member.filePath,
        });
        byCollection.set(collectionId, list);
      }
      return collections.map((collection) => ({
        ...collection,
        movies: byCollection.get(collection.id) ?? [],
      }));
    },
  };
}