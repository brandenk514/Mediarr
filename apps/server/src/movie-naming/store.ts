import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { createNamingFormatStore, type NamingFormatStore } from '../naming/store.js';

/** The movie-naming format's key in the generic `settings` table (#37). */
export const MOVIE_NAMING_FORMAT_KEY = 'movies.naming-format';

/** One tracked movie, in the shape the preview renderer needs (#37). */
export interface MovieNamingPreviewRow {
  movieId: string;
  title: string;
  year: number | null;
  /** The movie's folder on disk; null until a root folder assigns one. */
  path: string | null;
}

export interface MovieNamingStore extends NamingFormatStore {
  getMoviePreviewRow(movieId: string): Promise<MovieNamingPreviewRow | null>;
}

export function createMovieNamingStore(db: MediarrDb): MovieNamingStore {
  return {
    ...createNamingFormatStore(db, MOVIE_NAMING_FORMAT_KEY, 'movie'),

    async getMoviePreviewRow(movieId) {
      const [row] = await db
        .select({
          movieId: schema.movies.id,
          title: schema.movies.title,
          year: schema.movies.year,
          path: schema.movies.path,
        })
        .from(schema.movies)
        .where(eq(schema.movies.id, movieId))
        .limit(1);
      return row ?? null;
    },
  };
}
