import type { MovieMetadata, MovieMetadataSearchHit } from '@mediarr/shared';

/**
 * Movie metadata source (issue #34). TMDB is the only provider so far; the
 * interface exists so another source can be added later without touching
 * callers — mirroring TvMetadataProvider in the TV module (issue #23).
 *
 * Implementations surface failures as MovieMetadataError with a static
 * reason code — upstream bodies, URLs and the API key never leak into
 * messages, mirroring the media-server client rule in apps/server.
 */
/**
 * One country's release dates as the provider reports them (#519): the
 * cinema (premiere/theatrical) date and the digital and physical dates,
 * each YYYY-MM-DD or null when the provider knows none for that country.
 */
export interface MovieCountryReleaseDates {
  theatrical: string | null;
  digital: string | null;
  physical: string | null;
}

export interface MovieMetadataProvider {
  searchMovies(query: string): Promise<MovieMetadataSearchHit[]>;
  /** Null when TMDB has no movie with that id. */
  getMovie(tmdbId: number): Promise<MovieMetadata | null>;
  /**
   * The country's release dates (#519), keyed by the ISO 3166-1 alpha-2
   * code. Optional: a provider that does not track release dates omits
   * it, and the metadata refresh skips the fetch.
   */
  getReleaseDates?(tmdbId: number, country: string): Promise<MovieCountryReleaseDates>;
}

export type MovieMetadataErrorReason =
  | 'unauthorized'
  | 'not_found'
  | 'rate_limited'
  | 'upstream'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response';

export class MovieMetadataError extends Error {
  readonly reason: MovieMetadataErrorReason;

  constructor(reason: MovieMetadataErrorReason) {
    super(`movie metadata provider failure: ${reason}`);
    this.name = 'MovieMetadataError';
    this.reason = reason;
  }
}