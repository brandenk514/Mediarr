import type {
  BookAuthorMetadata,
  BookEditionMetadata,
  BookMetadataSearchHit,
  BookWorkMetadata,
} from '@mediarr/shared';

/**
 * Books metadata source (M7, issue #43). OpenLibrary is the only provider —
 * Readarr parity: Readarr's original GoodReads source is dead, and
 * OpenLibrary is its successor (free, anonymous, comprehensive). Google
 * Books was evaluated and documented as a non-goal for now (issue #43):
 * anonymous requests answer 429 with a zero per-project daily quota, so it
 * is unusable without a Google Cloud project + API key + quota management.
 * A secondary provider stays swappable behind this interface if evidence
 * ever demands it.
 *
 * ASIN lookup is unsupported: OpenLibrary parses an `asin:` search
 * qualifier but indexes no ASINs (live-verified: 200 with zero hits), so
 * the done-when's "title/ISBN/ASIN" reduces to title/ISBN in practice.
 *
 * Cover art needs no manifest round-trip (unlike CASA): covers.openlibrary.org
 * URLs are deterministic from a cover id, so the client builds them and the
 * UI degrades to a fallback tile when an id goes stale.
 *
 * Failures surface as BooksMetadataError with a static reason code —
 * upstream bodies, URLs and query text never leak into messages, mirroring
 * MusicMetadataError. There is no `unauthorized` reason: OpenLibrary is
 * anonymous (a descriptive User-Agent is required by their policy, not a
 * credential), so the movies module's 503 provider_not_configured path has
 * no counterpart here.
 */
export interface BooksMetadataProvider {
  searchBooks(query: string): Promise<BookMetadataSearchHit[]>;
  /** Null when OpenLibrary has no author with that key. */
  getAuthor(authorKey: string): Promise<BookAuthorMetadata | null>;
  /** Null when OpenLibrary has no work with that key. */
  getWork(workKey: string): Promise<BookWorkMetadata | null>;
  /**
   * The editions OpenLibrary lists for a work (#596 review): the
   * /works/{key}/editions.json endpoint. The data check (#596) found the
   * work's own first_publish_date empty for nearly every work — 0 of 12
   * carried a full date — while its editions carried them, so the refresh
   * of a book without editions picks its date from these. An empty list
   * when the work lists no editions; throws not_found when OpenLibrary has
   * no work with that key, like the other lookups.
   */
  getWorkEditions(workKey: string): Promise<BookEditionMetadata[]>;
  /** Null when OpenLibrary has no edition with that key. */
  getEdition(editionKey: string): Promise<BookEditionMetadata | null>;
  /**
   * The edition OpenLibrary knows under an ISBN (#596 review): nothing
   * writes the editions' key column, so an edition whose ISBN the library
   * holds is looked up by the ISBN instead — the /isbn/ endpoint answers
   * with the edition's own record. Throws on a malformed ISBN; null when
   * OpenLibrary has no edition under it.
   */
  getEditionByIsbn(isbn: string): Promise<BookEditionMetadata | null>;
}

/** A work with who wrote it, for someone who looks for a book to ask for (#616). */
export interface BooksCatalogWork {
  workKey: string;
  title: string;
  /** In OpenLibrary's order; empty when it names none. */
  authors: { authorKey: string; name: string }[];
  firstPublishYear: number | null;
  coverImageUrl: string | null;
}

/** Finding books that the library does not have (#616), at the same source and pace. */
export interface BooksCatalog {
  /** `signal` says that nobody waits for the answer any more; it rejects with an AbortError then. */
  searchWorks(query: string, signal?: AbortSignal): Promise<BooksCatalogWork[]>;
  /** Null when OpenLibrary has no work with that key. */
  findWork(workKey: string): Promise<BooksCatalogWork | null>;
  /** An author's works, those with the most editions first, up to a limit. */
  listWorks(authorKey: string): Promise<{ works: BooksCatalogWork[]; isCut: boolean }>;
}

export type BooksMetadataErrorReason =
  | 'not_found'
  | 'rate_limited'
  | 'upstream'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response';

export class BooksMetadataError extends Error {
  readonly reason: BooksMetadataErrorReason;

  constructor(reason: BooksMetadataErrorReason) {
    super(`books metadata provider failure: ${reason}`);
    this.name = 'BooksMetadataError';
    this.reason = reason;
  }
}