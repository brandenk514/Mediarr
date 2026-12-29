import type {
  TvMetadataEpisode,
  TvMetadataSearchHit,
  TvMetadataSeries,
} from '@mediarr/shared';

/**
 * Series/episode metadata source (issue #23). TMDB is the only provider so
 * far; the interface exists so TVDB (or another source) can be added later
 * without touching callers.
 *
 * Implementations surface failures as TvMetadataError with a static reason
 * code — upstream bodies, URLs and the API key never leak into messages,
 * mirroring the media-server client rule in apps/server.
 */
export interface TvMetadataProvider {
  searchSeries(query: string): Promise<TvMetadataSearchHit[]>;
  /** Null when TMDB has no series with that id. */
  getSeries(tmdbId: number): Promise<TvMetadataSeries | null>;
  getSeasonEpisodes(tmdbId: number, seasonNumber: number): Promise<TvMetadataEpisode[]>;
}

/** A series that the provider offers for a name or an external id (#641). */
export interface TvSeriesMatch {
  tmdbId: number;
  title: string;
  originalTitle: string | null;
  /** YYYY-MM-DD, or null when unknown. */
  firstAiredAt: string | null;
  /** ISO 3166-1 codes; what tells "The Office (US)" from the British one. */
  originCountries: string[];
}

/** What identifying files needs on top of the lookups (#641). */
export interface TvIdentifyProvider extends TvMetadataProvider {
  /** The year is that of the first episode. */
  findSeriesByName(title: string, year: number | null): Promise<TvSeriesMatch[]>;
  /** Null when the provider does not know the id, or it is not a series'. */
  findSeriesByExternalId(source: 'imdb' | 'tvdb', id: string): Promise<TvSeriesMatch | null>;
}

export type TvMetadataErrorReason =
  | 'unauthorized'
  | 'not_found'
  | 'rate_limited'
  | 'upstream'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response';

export class TvMetadataError extends Error {
  readonly reason: TvMetadataErrorReason;

  constructor(reason: TvMetadataErrorReason) {
    super(`tv metadata provider failure: ${reason}`);
    this.name = 'TvMetadataError';
    this.reason = reason;
  }
}