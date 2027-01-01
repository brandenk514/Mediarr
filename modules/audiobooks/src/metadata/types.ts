import type {
  AudiobookAuthorMetadata,
  AudiobookAuthorSearchHit,
  AudiobookBookMetadata,
  AudiobookChapterMetadata,
  AudiobookMetadataRegion,
  AudiobookMetadataSearchHit,
} from '@mediarr/shared';

/**
 * The audiobook metadata provider (M24, issue #407) — the online source
 * the metadata routes and the matching (#409) ask. The interface carries
 * no Audible specifics: a search by title, author or ASIN, a book by
 * ASIN, an author by name or ASIN, chapters by ASIN — the shapes the
 * issue names — so another store source (audiosilo-meta, AudiobookDB, …)
 * can land behind it without a caller changing.
 *
 * The region is part of every book lookup: ASINs are per-store — the same
 * book carries a different ASIN in each region — and the setting (#407)
 * decides which catalog a lookup means. Failures surface as
 * AudiobookMetadataError with a static reason code — upstream bodies,
 * URLs and query text never leak into messages, mirroring
 * BooksMetadataError. There is no `unauthorized` reason: the provider is
 * anonymous, so the movies module's 503 provider_not_configured path has
 * no counterpart here.
 */
export interface AudiobookMetadataProvider {
  /**
   * Books that match the query text — a title, an author, or an ASIN —
   * in the region's catalog, at most the source's own bound (Audnexus,
   * which searches Audible's catalog on its side, answers up to ten). An
   * empty list when nothing matches.
   */
  searchBooks(
    query: string,
    region: AudiobookMetadataRegion,
  ): Promise<AudiobookMetadataSearchHit[]>;
  /**
   * One book by its ASIN, with narrators, series and sequence, publisher,
   * runtime, abridged and the cover URL (#407). Throws not_found when the
   * store has no such book in that region — delisted and region-unavailable
   * answer the same way, the source's own 404s.
   */
  getBook(asin: string, region: AudiobookMetadataRegion): Promise<AudiobookBookMetadata>;
  /**
   * The chapters of a book by its ASIN (#407), in play order, at times
   * relative to the whole book. Throws not_found for an ASIN the store
   * does not have and for a book without chapter data: the source answers
   * 404 to both, so not_found does not say that the book is unknown.
   */
  getChapters(
    asin: string,
    region: AudiobookMetadataRegion,
  ): Promise<AudiobookChapterMetadata[]>;
  /**
   * Authors that match the name, deduped by their ASIN, in the source's
   * order (#407). An empty list when nothing matches; the source needs at
   * least two characters of a name.
   */
  searchAuthors(name: string): Promise<AudiobookAuthorSearchHit[]>;
  /**
   * One author by their ASIN, with the biography and the image (#407).
   * Throws not_found when the store has no such author.
   */
  getAuthor(asin: string, region: AudiobookMetadataRegion): Promise<AudiobookAuthorMetadata>;
}

export type AudiobookMetadataErrorReason =
  | 'not_found'
  | 'rate_limited'
  | 'upstream'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response';

export class AudiobookMetadataError extends Error {
  readonly reason: AudiobookMetadataErrorReason;

  constructor(reason: AudiobookMetadataErrorReason) {
    super(`audiobook metadata provider failure: ${reason}`);
    this.name = 'AudiobookMetadataError';
    this.reason = reason;
  }
}