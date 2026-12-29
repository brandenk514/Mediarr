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
 * What a getMovie call may ask for beyond the movie itself (#519): the
 * release dates ride the SAME request — the TMDB client folds
 * append_to_response=release_dates into the movie lookup, so the refresh
 * and the add flow cost one request per movie, never a second one.
 */
export interface MovieMetadataOptions {
  /**
   * ISO 3166-1 alpha-2 country whose release dates the metadata carries.
   * Absent: the metadata carries no release dates (the fields stay
   * undefined), and a provider that does not track them is none the wiser.
   */
  releaseDateCountry?: string;
}

/** What a search may narrow itself with, beyond the query (#640). */
export interface MovieMetadataSearchOptions {
  /**
   * The release year to search within (#640 identification): a file's name
   * carries the year, and the search that knows it finds the movie instead
   * of the franchise. Providers that ignore it answer as before.
   */
  year?: number;
}

/**
 * The movie an external id points at (#640): what an IMDb id in a file or
 * folder name resolves to through the provider's cross-reference. The year
 * comes from the provider's release date, and is null when it has none.
 */
export interface MovieExternalMatch {
  tmdbId: number;
  title: string;
  year: number | null;
}

export interface MovieMetadataProvider {
  searchMovies(query: string, options?: MovieMetadataSearchOptions): Promise<MovieMetadataSearchHit[]>;
  /**
   * Null when TMDB has no movie with that id. With
   * `options.releaseDateCountry` set, the returned metadata carries that
   * country's cinema/digital/physical release dates (#519); providers that
   * do not track release dates ignore the option and leave the fields
   * undefined.
   */
  getMovie(tmdbId: number, options?: MovieMetadataOptions): Promise<MovieMetadata | null>;
  /**
   * The movie an IMDb id names (#640): what `{imdb-tt0133093}` in a file or
   * folder name resolves to. Null when the provider does not know the id —
   * identification then falls through to the title rules, never guesses.
   */
  findByImdbId(imdbId: string): Promise<MovieExternalMatch | null>;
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