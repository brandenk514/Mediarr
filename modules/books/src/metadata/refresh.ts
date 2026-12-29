import { parsePreciseDate } from '@mediarr/shared';
import { BooksMetadataError, type BooksMetadataProvider } from './types.js';
import type { BooksRefreshStore } from './refresh-store.js';

/**
 * Books metadata refresh (#596): fills the publish date the calendar
 * places editions on, for every edition matched to an OpenLibrary key.
 *
 * Scope: every edition with a provider key — NOT gated on monitored,
 * like the music refresh and the movie refresh (#36). One edition lookup
 * per edition; the OpenLibrary client's throttle paces the run.
 *
 * The parsed date is write-through but null-inclusive on a successful run:
 * a date OpenLibrary withdrew is gone, so a moved or withdrawn edition
 * follows the provider instead of leaving the calendar on a stale date. A
 * failed or absent lookup keeps the stored values, like every other
 * refresh here.
 */
export interface BooksMetadataRefreshSummary {
  editionsScanned: number;
  /** Provider answered for the edition (even when it reported no date). */
  editionsRefreshed: number;
  /** Provider said the edition is gone, or the provider failed for it. */
  editionsFailed: number;
  /** Rows that received a written value this run. */
  editionsUpdated: number;
}

export async function runBooksMetadataRefresh(
  store: BooksRefreshStore,
  provider: BooksMetadataProvider,
): Promise<BooksMetadataRefreshSummary> {
  const summary: BooksMetadataRefreshSummary = {
    editionsScanned: 0,
    editionsRefreshed: 0,
    editionsFailed: 0,
    editionsUpdated: 0,
  };

  const editions = await store.listEditionsWithKey();
  for (const edition of editions) {
    summary.editionsScanned += 1;
    try {
      const meta = await provider.getEdition(edition.editionKey);
      if (meta === null) {
        summary.editionsFailed += 1;
        continue;
      }
      // Parsed, never guessed: an unparseable or absent date is a null
      // pair, and a successful run writes that null over the stored one.
      const precise = parsePreciseDate(meta.publishDate);
      const updated = await store.updateEditionPublishDate(edition.id, edition.editionKey, {
        publishDate: precise?.date ?? null,
        publishPrecision: precise?.precision ?? null,
      });
      if (updated) {
        summary.editionsUpdated += 1;
      }
      summary.editionsRefreshed += 1;
    } catch (error) {
      // One edition's provider failure never aborts the sweep — the same
      // isolation pattern as the movie and music refreshes and the
      // library-sync jobs. Anything that isn't a provider failure is a
      // bug; fail loudly.
      if (error instanceof BooksMetadataError) {
        summary.editionsFailed += 1;
        continue;
      }
      throw error;
    }
  }

  return summary;
}