import type { DiscoverTitleType, MediaRequestModule } from '@mediarr/shared';
import {
  MovieMetadataError,
  toReleaseYear,
  type MovieMetadataProvider,
} from '@mediarr/module-movies';
import { TvMetadataError, type TvMetadataProvider } from '@mediarr/module-tv';
import { CodedError } from '../lib/coded-error.js';

/** Null without a TMDB key. */
export interface TitleProviders {
  movieMetadataProvider: Pick<MovieMetadataProvider, 'getMovie'> | null;
  tvMetadataProvider: Pick<TvMetadataProvider, 'getSeries'> | null;
}

export interface TitleDetails {
  title: string;
  year: number | null;
  /** First release or first episode as YYYY-MM-DD. */
  releaseDate: string | null;
  posterUrl: string | null;
  backdropPath: string | null;
}

export function typeOf(module: MediaRequestModule): DiscoverTitleType {
  return module === 'movies' ? 'movie' : 'series';
}

/** Runs what asks TMDB, and turns its failures into codes. */
export async function fromTmdb<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof MovieMetadataError || error instanceof TvMetadataError)) throw error;
    if (error.reason === 'not_found') throw new CodedError(404, 'title_not_found');
    throw new CodedError(error.reason === 'rate_limited' ? 429 : 502, error.reason);
  }
}

/** The title as TMDB has it now. Fails with a `CodedError`. */
export async function lookUpTitle(
  { movieMetadataProvider, tvMetadataProvider }: TitleProviders,
  { module, tmdbId }: { module: MediaRequestModule; tmdbId: number },
): Promise<TitleDetails> {
  const found = await fromTmdb(async () => {
    if (module === 'movies') {
      if (movieMetadataProvider === null) return undefined;
      const movie = await movieMetadataProvider.getMovie(tmdbId);
      return movie && { ...movie, date: movie.releaseDate };
    }
    if (tvMetadataProvider === null) return undefined;
    const series = await tvMetadataProvider.getSeries(tmdbId);
    return series && { ...series, date: series.firstAiredAt };
  });
  if (found === undefined) throw new CodedError(503, 'provider_not_configured');
  if (found === null) throw new CodedError(404, 'title_not_found');
  const { title, date, posterUrl, backdropPath } = found;
  const year = toReleaseYear(date);
  // What is no real date has no year either, and Postgres would refuse it.
  return { title, year, releaseDate: year === null ? null : date, posterUrl, backdropPath };
}
