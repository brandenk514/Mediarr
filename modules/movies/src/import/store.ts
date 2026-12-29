import { and, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { MovieFileQuality } from '@mediarr/shared';
import { libraryFileGone } from '../library/has-file.js';
import { parseMovieFileQualityOrNull } from '../library/store.js';
import { qualityRank } from '../quality/grade.js';
import { foldTitle } from './filename.js';

/**
 * Minimal persistence surface the movie import engine (issue #144) needs,
 * so attribution logic is testable without a live Postgres — same pattern
 * as TvImportStore in the TV module.
 */

/** A synced movie item (media_items joined to a 'movies' media library). */
export interface MovieImportItemRow {
  id: string;
  title: string;
  /** Server-reported production year; null when the server has none. */
  year: number | null;
  /** The item's add date (#638); null when the server reports none. */
  addedAt: Date | null;
  /** Walker details (issue #86 contract); `details` is jsonb, so unknown. */
  details: Record<string, unknown> | null;
}

export interface MovieRow {
  id: string;
  /** TMDB provider id — null until the library learns it; import backfills it (#357). */
  tmdbId: number | null;
  /** Tracked year — the engine uses it to break title ties (remakes). */
  year: number | null;
  /** The synced item the row is linked to — recognizes a re-identified or
   *  year-corrected movie on re-import; null when unlinked. */
  mediaItemId: string | null;
  /** The library_files row the movie's file is (#638); null until a file links. */
  libraryFileId: string | null;
  /** The file's graded quality (#640): what the slot carries now, null when ungraded. */
  quality: MovieFileQuality | null;
}

/**
 * A tracked row with its title (#640): identification's candidate material
 * — #645's best guesses name the rows they offer. The engine matches by the
 * title it was given, so its rows stay title-less.
 */
export interface MovieTitleRow extends MovieRow {
  title: string;
}

export interface MovieFileWrite {
  movieId: string;
  mediaItemId: string;
  /** The linked item's add date (#638); null when the server reports none. */
  addedAt: Date | null;
  filePath: string;
  /** Graded filename quality (#144); null when no tokens parse. */
  quality: MovieFileQuality | null;
}

/**
 * The file slot of an imported download (#639): what the link step writes
 * when a placed file resolves to a tracked movie. The add date is the
 * import moment, and it only lands while the row carries no date.
 */
export interface MovieFileLinkWrite {
  movieId: string;
  /** The library_files row of the placed file. */
  libraryFileId: string;
  /** The placed path inside the root folder. */
  filePath: string;
  /** Graded from the release name (#639); null when no tokens parse. */
  quality: MovieFileQuality | null;
  addedAt: Date;
}

/**
 * The file slot write identification makes (#640): like the import's link
 * (#639), it sets the movie's file — and when a file replaces the one the
 * movie points at, the replaced file becomes a version of the movie
 * (#640's movie_versions), so nothing is lost by the upgrade.
 */
export interface IdentifiedFileLinkWrite {
  movieId: string;
  /** The library_files row of the identified file. */
  libraryFileId: string;
  /** The absolute path, as the sync and the import write it. */
  filePath: string;
  /** Graded from the file name (#640); null when no tokens parse. */
  quality: MovieFileQuality | null;
  /** The identification moment; it only lands while the row carries no date. */
  addedAt: Date;
  /** The file the movie points at now, when this link replaces it (#640). */
  replacedFile?: { libraryFileId: string; quality: MovieFileQuality | null } | null;
}

/** A file that is not the movie's default, kept as another version (#640). */
export interface MovieVersionWrite {
  movieId: string;
  libraryFileId: string;
  quality: MovieFileQuality | null;
}

/**
 * A version that can take over the movie's file slot (#687 review): the
 * version row joined to its file, for the promotion identification makes
 * when the file the movie points at is gone and a version is still there.
 */
export interface MovieVersionFile {
  libraryFileId: string;
  /** The version row's grade, parsed; null when no tokens parse. */
  quality: MovieFileQuality | null;
  /** The version file's absolute path. */
  filePath: string;
}

export interface MovieImportStore {
  /** Every movie item under libraries mapped to the 'movies' module. */
  listMovieItems(): Promise<MovieImportItemRow[]>;
  findMovieByTmdbId(tmdbId: number): Promise<MovieRow | null>;
  /** All exact-title matches — the engine breaks ties by year, never guesses. */
  findMoviesByTitle(title: string): Promise<MovieRow[]>;
  /**
   * Title matches under the title fold (#640, extended by #687's review):
   * scene names are not written the way libraries are ("the matrix" is
   * "The Matrix"), and the fold reaches punctuation, accents and repeated
   * spaces — which the database's lower() folds none of. The rows are
   * therefore folded here, with the same pure function the callers use,
   * and the match is the fold's own.
   */
  findMoviesByFoldedTitle(folded: string): Promise<MovieTitleRow[]>;
  /**
   * The movie this file already belongs to (#640 step 1): one that points
   * at the library_files row, or has no such link and carries the file's
   * ABSOLUTE path — the root folder + relative path a media server reports.
   * A linked row's path may be stale: its file moved, and this is a new one. A relative path
   * alone identifies nothing (#687 review): the same relative path in two
   * root folders is two files, and matching on it marked the second one
   * identified without ever linking it.
   */
  findMovieForFile(query: {
    libraryFileId: string;
    absolutePath: string;
  }): Promise<MovieRow | null>;
  createMovie(row: {
    title: string;
    tmdbId: number | null;
    year: number | null;
  }): Promise<MovieRow>;
  /** Writes the file state onto an existing movie row. */
  updateMovieFile(write: MovieFileWrite): Promise<void>;
  /**
   * Links a file an import just placed (#639): the file slot takes the
   * placed path and its grade, and the row gains the library_files link.
   * mediaItemId stays the sync engine's. The add date is set at the first
   * link and never moved — a better file replaces the link without
   * re-dating the movie. A row that already points at this file is left
   * alone, so a re-run changes nothing — unless the re-download changed
   * the row's path or grade (#639 review): the same path lands on the
   * same library_files row, and the file link alone cannot tell the two
   * imports apart. Resolves true when THIS call wrote the link.
   */
  linkImportedFile(write: MovieFileLinkWrite): Promise<boolean>;
  /**
   * Links a file identification settled on (#640): the movie's file slot
   * takes the file, and when it replaces a file the row points at, the
   * replaced file becomes a version (#640). The add date is the
   * identification moment and only lands while the row carries no date —
   * a better file replaces the link without re-dating the movie, as the
   * import's link does (#639). Resolves true when THIS call wrote the link.
   */
  linkIdentifiedFile(write: IdentifiedFileLinkWrite): Promise<boolean>;
  /**
   * Keeps a file that is not the movie's default as another version (#640):
   * a second release, or the other part. A re-run finds its row already
   * there and changes nothing.
   */
  addMovieVersion(write: MovieVersionWrite): Promise<void>;
  /**
   * Whether the library file the scanner has marked gone (#637) — the mark
   * that makes a movie count as missing while its file is not on the disk
   * (#639 review). Identification asks it before it lets an incoming file
   * replace the one the movie points at (#687 review).
   */
  movieFileGone(libraryFileId: string): Promise<boolean>;
  /**
   * The version that can take over the movie's file slot when the file the
   * movie points at is gone and a version is still there (#687 review): the
   * best-graded version whose file is not gone. The best grade wins by the
   * same ranking the file slot uses, an ungraded version loses to a graded
   * one, and a tie falls to the file id so the pick is deterministic — the
   * version table carries no date to order by. Null when no version is
   * there to take over.
   */
  findVersionToPromote(movieId: string): Promise<MovieVersionFile | null>;
  /**
   * The movies whose file is gone, or that have none at all, while a version
   * is still there (#687 review).
   */
  findMoviesToPromote(): Promise<MovieRow[]>;
  /**
   * Drops a version row after its file has taken over the movie's file
   * slot (#687 review) — the slot file is not a version of itself. A row
   * that is not there is a no-op, so a re-run changes nothing.
   */
  removeMovieVersion(movieId: string, libraryFileId: string): Promise<void>;
  /**
   * Fills a TMDB id the row lacks (#357): set-when-null, so a refresh or
   * manual edit that set the id first is never overwritten. Returns false —
   * without writing — when another row already holds the id (tmdb_id is
   * UNIQUE; a collision would crash the run instead of being skipped).
   */
  backfillMovieTmdbId(movieId: string, tmdbId: number): Promise<boolean>;
}

/** The columns behind a MovieRow, shared by every read and the insert. */
const MOVIE_ROW = {
  id: schema.movies.id,
  tmdbId: schema.movies.tmdbId,
  year: schema.movies.year,
  mediaItemId: schema.movies.mediaItemId,
  libraryFileId: schema.movies.libraryFileId,
  quality: schema.movies.quality,
};

/** The columns behind a MovieTitleRow (#640's candidate material). */
const MOVIE_TITLE_ROW = {
  ...MOVIE_ROW,
  title: schema.movies.title,
};

/** Maps a raw read onto a MovieRow; the quality column is jsonb, so parse it. */
function toMovieRow(raw: {
  id: string;
  tmdbId: number | null;
  year: number | null;
  mediaItemId: string | null;
  libraryFileId: string | null;
  quality: unknown;
}): MovieRow {
  return {
    id: raw.id,
    tmdbId: raw.tmdbId,
    year: raw.year,
    mediaItemId: raw.mediaItemId,
    libraryFileId: raw.libraryFileId,
    quality: parseMovieFileQualityOrNull(raw.quality),
  };
}

export function createMovieImportStore(db: MediarrDb): MovieImportStore {
  return {
    async listMovieItems() {
      const rows = await db
        .select({
          id: schema.mediaItems.id,
          title: schema.mediaItems.title,
          year: schema.mediaItems.year,
          addedAt: schema.mediaItems.addedAt,
          details: schema.mediaItems.details,
        })
        .from(schema.mediaItems)
        .innerJoin(
          schema.mediaLibraries,
          and(
            eq(schema.mediaItems.mediaLibraryId, schema.mediaLibraries.id),
            eq(schema.mediaLibraries.moduleId, 'movies'),
          ),
        )
        .where(eq(schema.mediaItems.contentType, 'movie'));
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        year: row.year,
        addedAt: row.addedAt,
        details: (row.details ?? null) as Record<string, unknown> | null,
      }));
    },

    async findMovieByTmdbId(tmdbId) {
      const [row] = await db
        .select(MOVIE_ROW)
        .from(schema.movies)
        .where(eq(schema.movies.tmdbId, tmdbId))
        .limit(1);
      return row === undefined ? null : toMovieRow(row);
    },

    async findMoviesByTitle(title) {
      const rows = await db
        .select(MOVIE_ROW)
        .from(schema.movies)
        .where(eq(schema.movies.title, title));
      return rows.map(toMovieRow);
    },

    async findMoviesByFoldedTitle(folded) {
      if (folded === '') return [];
      // #687 review: the fold reaches punctuation, accents and repeated
      // spaces, and no SQL spelling of the accent fold exists without a
      // database extension — so the rows are folded here, with the same
      // pure function every caller uses, and matched by the fold itself.
      // The table is a library's worth of movies and the run is a
      // background job; the scan is the honest cost of a fold both sides
      // share.
      const rows = await db.select(MOVIE_TITLE_ROW).from(schema.movies);
      return rows
        .map((row) => ({ ...toMovieRow(row), title: row.title }))
        .filter((row) => foldTitle(row.title) === folded);
    },

    async findMovieForFile({ libraryFileId, absolutePath }) {
      // The file's own row, or the ABSOLUTE path (#687 review): a relative
      // path only identifies a file together with its root folder, and the
      // same relative path in two folders is two files. The absolute path
      // carries the root folder in itself, so it cannot cross folders; a
      // movie the import linked still answers on its library_files link.
      const [row] = await db
        .select(MOVIE_ROW)
        .from(schema.movies)
        .where(
          or(
            eq(schema.movies.libraryFileId, libraryFileId),
            and(isNull(schema.movies.libraryFileId), eq(schema.movies.filePath, absolutePath)),
          ),
        )
        .limit(1);
      return row === undefined ? null : toMovieRow(row);
    },

    async createMovie(row) {
      const [created] = await db
        .insert(schema.movies)
        .values({ title: row.title, tmdbId: row.tmdbId, year: row.year })
        .returning(MOVIE_ROW);
      if (!created) {
        throw new Error('Movie insert returned no row');
      }
      return toMovieRow(created);
    },

    async updateMovieFile(write) {
      // The two statements are mutually exclusive on library_file_id
      // (#639 review): a row an import linked keeps its file's path, grade
      // and date — the next sync must not write the server's placed name
      // (which carries no quality tokens) over them — and moves its
      // media-server link only. An unlinked row refreshes the whole file
      // slot, as before.
      await db
        .update(schema.movies)
        .set({ mediaItemId: write.mediaItemId })
        .where(
          and(
            eq(schema.movies.id, write.movieId),
            isNotNull(schema.movies.libraryFileId),
          ),
        );
      await db
        .update(schema.movies)
        .set({
          mediaItemId: write.mediaItemId,
          // The link and its add date are the item's current facts — they
          // always refresh (#638), like the path and the grade.
          addedAt: write.addedAt,
          filePath: write.filePath,
          quality: write.quality,
        })
        .where(
          and(
            eq(schema.movies.id, write.movieId),
            isNull(schema.movies.libraryFileId),
          ),
        );
    },

    async linkImportedFile(write) {
      // The graded JSON text as the comparison parameter; an ungraded
      // write rides as SQL NULL, so an ungraded row stays a no-op.
      const qualityParam = write.quality === null ? null : JSON.stringify(write.quality);
      const updated = await db
        .update(schema.movies)
        .set({
          filePath: write.filePath,
          quality: write.quality,
          libraryFileId: write.libraryFileId,
          // The date is set at the first link and never moved (#639). The
          // driver takes the bound date as an ISO string (postgres-js).
          addedAt: sql`coalesce(${schema.movies.addedAt}, ${write.addedAt.toISOString()}::timestamptz)`,
        })
        .where(
          and(
            eq(schema.movies.id, write.movieId),
            // A re-run finds the row already pointing at this file — but a
            // re-download of the same path lands on the same library_files
            // row (#639 review), and the file link alone cannot tell the
            // two imports apart: the write also fires while the row's path
            // or grade differs, so the re-downloaded file's grade replaces
            // the old one.
            or(
              sql`${schema.movies.libraryFileId} is distinct from ${write.libraryFileId}`,
              sql`${schema.movies.filePath} is distinct from ${write.filePath}`,
              sql`${schema.movies.quality} is distinct from ${qualityParam}`,
            ),
          ),
        )
        .returning({ id: schema.movies.id });
      return updated.length > 0;
    },

    async linkIdentifiedFile(write) {
      // The graded JSON text as the comparison parameter; an ungraded
      // write rides as SQL NULL, so an ungraded row stays a no-op — the
      // same guard the import's link uses (#639).
      const qualityParam = write.quality === null ? null : JSON.stringify(write.quality);
      return db.transaction(async (tx) => {
        if (write.replacedFile !== undefined && write.replacedFile !== null) {
          // The replaced file stays as a version of this movie (#640); a
          // re-run finds its row already there.
          await tx
            .insert(schema.movieVersions)
            .values({
              movieId: write.movieId,
              libraryFileId: write.replacedFile.libraryFileId,
              quality: write.replacedFile.quality,
            })
            .onConflictDoNothing();
        }
        const updated = await tx
          .update(schema.movies)
          .set({
            filePath: write.filePath,
            quality: write.quality,
            libraryFileId: write.libraryFileId,
            // The date is set at the first link and never moved (#639's
            // rule, kept): the driver takes the bound date as an ISO string
            // (postgres-js).
            addedAt: sql`coalesce(${schema.movies.addedAt}, ${write.addedAt.toISOString()}::timestamptz)`,
          })
          .where(
            and(
              eq(schema.movies.id, write.movieId),
              or(
                sql`${schema.movies.libraryFileId} is distinct from ${write.libraryFileId}`,
                sql`${schema.movies.filePath} is distinct from ${write.filePath}`,
                sql`${schema.movies.quality} is distinct from ${qualityParam}`,
              ),
            ),
          )
          .returning({ id: schema.movies.id });
        return updated.length > 0;
      });
    },

    async addMovieVersion(write) {
      await db
        .insert(schema.movieVersions)
        .values({
          movieId: write.movieId,
          libraryFileId: write.libraryFileId,
          quality: write.quality,
        })
        .onConflictDoNothing();
    },

    async movieFileGone(libraryFileId) {
      // The gone mark the scanner writes (#637) and the has-file rule reads
      // (#638): a second scan missed the file, so the row still carries its
      // path but the file is not on the disk.
      const [row] = await db
        .select({ id: schema.libraryFiles.id })
        .from(schema.libraryFiles)
        .where(and(eq(schema.libraryFiles.id, libraryFileId), isNotNull(schema.libraryFiles.goneAt)))
        .limit(1);
      return row !== undefined;
    },

    async findVersionToPromote(movieId) {
      const rows = await db
        .select({
          libraryFileId: schema.movieVersions.libraryFileId,
          quality: schema.movieVersions.quality,
          rootPath: schema.rootFolders.path,
          path: schema.libraryFiles.path,
        })
        .from(schema.movieVersions)
        .innerJoin(
          schema.libraryFiles,
          eq(schema.libraryFiles.id, schema.movieVersions.libraryFileId),
        )
        .innerJoin(schema.rootFolders, eq(schema.rootFolders.id, schema.libraryFiles.rootFolderId))
        // A version whose file is gone too cannot take the slot over — it
        // would recreate the very state the promotion fixes (#687 review).
        .where(and(eq(schema.movieVersions.movieId, movieId), sql`${schema.libraryFiles.goneAt} is null`));
      if (rows.length === 0) return null;
      const rankOf = (quality: unknown): number | null => {
        const parsed = parseMovieFileQualityOrNull(quality);
        return parsed === null ? null : qualityRank(parsed);
      };
      let best = rows[0]!;
      for (const row of rows.slice(1)) {
        const candidate = rankOf(row.quality);
        const current = rankOf(best.quality);
        const better = candidate !== null && (current === null || candidate < current);
        // A tie — both graded alike, or both ungraded — falls to the file
        // id, so the pick never depends on the row order (#687 review).
        const tieBreak = candidate === current && row.libraryFileId < best.libraryFileId;
        if (better || tieBreak) best = row;
      }
      return {
        libraryFileId: best.libraryFileId,
        quality: parseMovieFileQualityOrNull(best.quality),
        filePath: `${best.rootPath}/${best.path}`,
      };
    },

    async findMoviesToPromote() {
      const { movies, movieVersions } = schema;
      const rows = await db
        .select(MOVIE_ROW)
        .from(movies)
        .where(
          and(
            or(
              libraryFileGone(movies.libraryFileId),
              and(isNull(movies.libraryFileId), isNull(movies.mediaItemId)),
            ),
            sql`exists (select 1 from ${movieVersions} where ${movieVersions.movieId} = ${movies.id} and not (${libraryFileGone(movieVersions.libraryFileId)}))`,
          ),
        );
      return rows.map(toMovieRow);
    },

    async removeMovieVersion(movieId, libraryFileId) {
      await db
        .delete(schema.movieVersions)
        .where(
          and(
            eq(schema.movieVersions.movieId, movieId),
            eq(schema.movieVersions.libraryFileId, libraryFileId),
          ),
        );
    },

    async backfillMovieTmdbId(movieId, tmdbId) {
      // Conflict check first: tmdb_id is UNIQUE, and two title-only rows can
      // both end up matching the same provider entry — a second adoption must
      // skip, not crash the run (mirrors the TV adoptSeriesTmdbId collision
      // skip from #278).
      const [conflict] = await db
        .select({ id: schema.movies.id })
        .from(schema.movies)
        .where(and(eq(schema.movies.tmdbId, tmdbId), ne(schema.movies.id, movieId)))
        .limit(1);
      if (conflict !== undefined) {
        return false;
      }
      // The isNull guard keeps a concurrent or manual assignment from being
      // overwritten — a backfill only fills a gap, never rewrites an id.
      const [updated] = await db
        .update(schema.movies)
        .set({ tmdbId })
        .where(and(eq(schema.movies.id, movieId), isNull(schema.movies.tmdbId)))
        .returning({ id: schema.movies.id });
      return updated !== undefined;
    },
  };
}