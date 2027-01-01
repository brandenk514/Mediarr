import { Router, type Response } from 'express';
import { z } from 'zod';
import { ERROR_RESPONSE, type AudiobookMetadataRegion } from '@mediarr/shared';
import {
  AudiobookMetadataError,
  type AudiobookMetadataErrorReason,
  type AudiobookMetadataProvider,
} from '@mediarr/module-audiobooks';
import type { AudiobookSettingsStore } from '../audiobooks-scan/settings.js';

/**
 * The audiobook metadata routes (M24, issue #407): the online provider —
 * Audnexus, for the search that finds the ASIN and for the book, author
 * and chapter details by ASIN — under
 * /api/v1/modules/audiobooks/metadata/, for any signed-in user, the way
 * the other modules' metadata routes are user-facing (#43). The region
 * comes from the audiobook settings (#407): ASINs are per-store, and the
 * setting decides which catalog a lookup means. Provider failures answer
 * with the reason's static code, the way the books module's routes do —
 * upstream bodies never reach a response.
 */
export interface AudiobookMetadataRouteDeps {
  provider: Pick<
    AudiobookMetadataProvider,
    'searchBooks' | 'getBook' | 'getChapters' | 'searchAuthors' | 'getAuthor'
  >;
  settings: Pick<AudiobookSettingsStore, 'get'>;
}

// Matches the books module's metadata search bounds (#43).
const SEARCH_QUERY_SCHEMA = z.string().trim().min(1).max(100);
// The author search's own bound: Audnexus needs at least two characters.
const AUTHOR_NAME_SCHEMA = z.string().trim().min(2).max(100);
// ASINs are ten characters of letters and digits — the shape the real
// catalog carries, "B"-prefixed and plain-numeric alike (#407). The
// client re-guards and uppercases before any request leaves.
const ASIN_SCHEMA = z.string().regex(/^[A-Za-z0-9]{10}$/);

// Provider failures are upstream problems, not client errors — except a
// missing record (404) and rate-limit pressure (429), which the caller can
// act on. There is no `unauthorized` code: the provider is anonymous.
const STATUS_BY_REASON: Record<AudiobookMetadataErrorReason, number> = {
  not_found: 404,
  rate_limited: 429,
  upstream: 502,
  timeout: 502,
  unreachable: 502,
  invalid_response: 502,
};

export function audiobookMetadataRoutes(deps: AudiobookMetadataRouteDeps): Router {
  const router = Router();
  const { provider, settings } = deps;

  function respondError(res: Response, reason: AudiobookMetadataErrorReason): void {
    // eslint-disable-next-line security/detect-object-injection -- reason is an AudiobookMetadataErrorReason union member, never user input
    res.status(STATUS_BY_REASON[reason]).json(ERROR_RESPONSE.parse({ error: reason }));
  }

  async function run<T>(res: Response, work: () => Promise<T>): Promise<void> {
    try {
      res.json(await work());
    } catch (error) {
      if (error instanceof AudiobookMetadataError) {
        respondError(res, error.reason);
        return;
      }
      // Unknown failures propagate to the server's error handler, which
      // logs and answers a static internal_error.
      throw error;
    }
  }

  function badRequest(res: Response, error: string): void {
    res.status(400).json(ERROR_RESPONSE.parse({ error }));
  }

  // The region the settings name (#407), read per request the way the
  // scan routes read the settings: a changed setting needs no restart.
  async function region(): Promise<AudiobookMetadataRegion> {
    return (await settings.get()).metadataRegion;
  }

  // The book search (#407): a title, an author, or an ASIN — the query
  // text finds the book's ASIN in the region's catalog, and the details
  // follow under /book/:asin.
  router.get('/search', async (req, res) => {
    const parsed = SEARCH_QUERY_SCHEMA.safeParse(req.query.q);
    if (!parsed.success) {
      badRequest(res, 'invalid_query');
      return;
    }
    await run(res, async () => provider.searchBooks(parsed.data, await region()));
  });

  // One book by its ASIN (#407): the details the matching (#409) fills a
  // book with — narrators, series and sequence, publisher, runtime,
  // abridged, cover URL.
  router.get('/book/:asin', async (req, res) => {
    const parsed = ASIN_SCHEMA.safeParse(req.params.asin);
    if (!parsed.success) {
      badRequest(res, 'invalid_asin');
      return;
    }
    await run(res, async () => provider.getBook(parsed.data, await region()));
  });

  // The book's chapters (#407), in play order, at times relative to the
  // whole book; 404 not_found also when the book has no chapter data.
  router.get('/book/:asin/chapters', async (req, res) => {
    const parsed = ASIN_SCHEMA.safeParse(req.params.asin);
    if (!parsed.success) {
      badRequest(res, 'invalid_asin');
      return;
    }
    await run(res, async () => provider.getChapters(parsed.data, await region()));
  });

  // The author search (#407) by name — deduped by ASIN, the client's
  // answer; the details follow under /authors/:asin.
  router.get('/authors', async (req, res) => {
    const parsed = AUTHOR_NAME_SCHEMA.safeParse(req.query.q);
    if (!parsed.success) {
      badRequest(res, 'invalid_query');
      return;
    }
    await run(res, () => provider.searchAuthors(parsed.data));
  });

  // One author by their ASIN (#407): the biography and the image.
  router.get('/authors/:asin', async (req, res) => {
    const parsed = ASIN_SCHEMA.safeParse(req.params.asin);
    if (!parsed.success) {
      badRequest(res, 'invalid_asin');
      return;
    }
    await run(res, async () => provider.getAuthor(parsed.data, await region()));
  });

  return router;
}