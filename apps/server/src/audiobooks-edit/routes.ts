/**
 * The audiobook editing routes (M24, issue #408): the hand corrections to
 * the module's rows — one book, a batch, the credits and the lists behind
 * them, and the play order. Mounted for admins only beside the scan
 * routes (#404); every field an edit writes is locked on the book, and a
 * lock is lifted again through the locks route. The store does the work;
 * the routes validate and answer, the way the management routes do (#123).
 */

import { Router } from 'express';
import {
  AUDIOBOOK_BATCH_EDIT_REQUEST,
  AUDIOBOOK_COUNT_RESPONSE,
  AUDIOBOOK_EDIT_REQUEST,
  AUDIOBOOK_LOCKS_REQUEST,
  AUDIOBOOK_PLAY_ORDER_REQUEST,
  AUDIOBOOK_RENAME_REQUEST,
  AUDIOBOOK_TAG_RENAME_REQUEST,
  AUDIOBOOK_TAG_REMOVE_REQUEST,
} from '@mediarr/shared';
import { deleteItem, putItem } from '../management/routes.js';
import { ManagementError } from '../management/service.js';
import type { LibraryScanTrigger } from '../library-scan/jobs.js';
import type { AudiobookScanStore } from '../audiobooks-scan/store.js';
import type { AudiobookEditStore } from './store.js';

export interface AudiobookEditRouteDeps {
  store: AudiobookEditStore;
  /**
   * The book's rescan target (#408 review): a corrected play order moves
   * the chapters, and the book's rescan is what rebuilds them in the
   * order that plays now.
   */
  rescan: Pick<AudiobookScanStore, 'rescanTarget'>;
  /** The library scans the correction's rescan starts (#637/#661). */
  libraryScanTrigger: Pick<LibraryScanTrigger, 'scan' | 'scanFolder'>;
}

export function audiobookEditRoutes(deps: AudiobookEditRouteDeps): Router {
  const router = Router();

  // Edit one book (#408): every field the body names is written and
  // locked, every field it leaves out keeps its stored value. The body
  // must name at least one field, and the publish date and its precision
  // travel together (#596) — the request schema checks both.
  putItem(router, '/:bookId', AUDIOBOOK_EDIT_REQUEST, (id, body) => deps.store.editBook(id, body));

  // Replace the book's lock list (#408): an empty list lifts every lock,
  // and a field the list carries is locked without being edited. The edit
  // routes lock what they write on their own; this route is the hand on
  // the rest.
  putItem(router, '/:bookId/locks', AUDIOBOOK_LOCKS_REQUEST, (id, body) =>
    deps.store.setLocks(id, body.lockedFields),
  );

  // Correct the book's play order (#408): the audio files in the order
  // they should play, first is 1. The list must name every audio file of
  // the book exactly once; the correction locks the play order, and the
  // read step (#405) keeps it from then on. The chapters were built in
  // the order that played, so the correction starts the book's rescan
  // (#408 review): the read step rebuilds the chapters in the order that
  // plays now. A book whose chapters a person locked keeps them — the
  // read step would leave them alone anyway — and a book whose files are
  // all gone has no folder to rescan.
  putItem(router, '/:bookId/play-order', AUDIOBOOK_PLAY_ORDER_REQUEST, async (id, body) => {
    const book = await deps.store.setPlayOrder(id, body.libraryFileIds);
    if (!book.lockedFields.includes('chapters')) {
      const target = await deps.rescan.rescanTarget(id);
      if (target !== null) {
        // A loose file's book sits in the root folder itself: the whole
        // folder's scan is its rescan, the way the rescan route reads it.
        if (target.folder === '') {
          await deps.libraryScanTrigger.scan(target.rootFolderId);
        } else {
          await deps.libraryScanTrigger.scanFolder(target.rootFolderId, target.folder);
        }
      }
    }
    return book;
  });

  // Batch edit across many books (#408): one transaction that applies to
  // every named book or to none — an unknown book id fails the batch. The
  // cap lives in the request schema; the answer counts the books written.
  router.post('/batch', async (req, res, next) => {
    try {
      const parsed = AUDIOBOOK_BATCH_EDIT_REQUEST.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(AUDIOBOOK_COUNT_RESPONSE.parse(await deps.store.batchEdit(parsed.data)));
    } catch (error) {
      if (error instanceof ManagementError) {
        res.status(error.status).json({ error: error.code });
        return;
      }
      next(error);
    }
  });

  // Rename an author (#408). Renaming to a name that already exists merges
  // the two: every book link moves to the row that keeps the name, and
  // the row that gave its name up goes. The renamed books lock their
  // authors, the way an edit does.
  putItem(router, '/authors/:authorId', AUDIOBOOK_RENAME_REQUEST, (id, body) =>
    deps.store.renameAuthor(id, body),
  );
  deleteItem(router, '/authors/:authorId', (id) => deps.store.deleteAuthor(id));

  // Rename a narrator; merging works as for authors (#408).
  putItem(router, '/narrators/:narratorId', AUDIOBOOK_RENAME_REQUEST, (id, body) =>
    deps.store.renameNarrator(id, body),
  );
  deleteItem(router, '/narrators/:narratorId', (id) => deps.store.deleteNarrator(id));

  // Rename a series; merging works as for authors (#408). A book that
  // belongs to both rows keeps the row that survives, at its sequence.
  putItem(router, '/series/:seriesId', AUDIOBOOK_RENAME_REQUEST, (id, body) =>
    deps.store.renameSeries(id, body),
  );
  deleteItem(router, '/series/:seriesId', (id) => deps.store.deleteSeries(id));

  // Tags and genres are free text on the books, not rows of their own
  // (#408): the rename and the removal run over every book that carries
  // the value, and the answer counts the books written. An operation that
  // matches nothing answers 0, not an error — a rename of a value no book
  // carries is the same no-op a repeated request makes.
  router.post('/tags/rename', async (req, res) => {
    const parsed = AUDIOBOOK_TAG_RENAME_REQUEST.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    res.json(AUDIOBOOK_COUNT_RESPONSE.parse(await deps.store.renameTags(parsed.data.from, parsed.data.to)));
  });

  router.post('/tags/remove', async (req, res) => {
    const parsed = AUDIOBOOK_TAG_REMOVE_REQUEST.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    res.json(AUDIOBOOK_COUNT_RESPONSE.parse(await deps.store.removeTag(parsed.data.value)));
  });

  router.post('/genres/rename', async (req, res) => {
    const parsed = AUDIOBOOK_TAG_RENAME_REQUEST.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    res.json(AUDIOBOOK_COUNT_RESPONSE.parse(await deps.store.renameGenres(parsed.data.from, parsed.data.to)));
  });

  router.post('/genres/remove', async (req, res) => {
    const parsed = AUDIOBOOK_TAG_REMOVE_REQUEST.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    res.json(AUDIOBOOK_COUNT_RESPONSE.parse(await deps.store.removeGenre(parsed.data.value)));
  });

  return router;
}