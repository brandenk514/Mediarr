import { Router } from 'express';
import { z } from 'zod';
import {
  AUDIOBOOK_SCAN_REQUEST,
  AUDIOBOOK_SCAN_STARTED_RESPONSE,
  AUDIOBOOK_SETTINGS_REQUEST,
  type AudiobookMetadataRegion,
  type AudiobookMetadataSource,
  type AudiobookSettings,
} from '@mediarr/shared';
import type { LibraryScanTrigger } from '../library-scan/jobs.js';
import type { RootFolderStore } from '../root-folders/store.js';
import type { AudiobookSettingsStore } from './settings.js';
import type { AudiobookScanStore } from './store.js';

/**
 * The audiobook scan's routes (#404); mounted for admins only, the way the
 * library scans' are (#637). The trigger starts the library scans of the
 * audiobook root folders — the walk is #661's — and the grouping follows
 * each of them, so the answer carries those scans' job ids. The single-book
 * rescan rescans one book's folder the same way.
 */
export interface AudiobookScanRouteDeps {
  rootFolderStore: Pick<RootFolderStore, 'list'>;
  /** The library scans (#637/#661) that record the files the grouping reads. */
  libraryScanTrigger: Pick<LibraryScanTrigger, 'scan' | 'scanFolder'>;
  settings: Pick<AudiobookSettingsStore, 'get' | 'set'>;
  store: Pick<AudiobookScanStore, 'rescanTarget'>;
}

const ID_SCHEMA = z.string().uuid();

/** Omitted settings fields keep their stored value (#404, #405, #407). */
function mergeSettingsUpdate(
  current: AudiobookSettings,
  patch: {
    subtitleFromFolder?: boolean;
    metadataPrecedence?: AudiobookMetadataSource[];
    metadataRegion?: AudiobookMetadataRegion;
    playedFromPercent?: number | null;
  },
): AudiobookSettings {
  return {
    subtitleFromFolder: patch.subtitleFromFolder ?? current.subtitleFromFolder,
    metadataPrecedence: patch.metadataPrecedence ?? current.metadataPrecedence,
    metadataRegion: patch.metadataRegion ?? current.metadataRegion,
    // Null is a choice here: the last 10 seconds alone.
    playedFromPercent:
      patch.playedFromPercent === undefined ? current.playedFromPercent : patch.playedFromPercent,
  };
}

export function audiobookScanRoutes(deps: AudiobookScanRouteDeps): Router {
  const router = Router();

  // Starts the library scans of the audiobook root folders; the grouping
  // follows each scan that completes (#404). One root folder by id, or all
  // of them when the body names none.
  router.post('/scan', async (req, res, next) => {
    try {
      const parsed = AUDIOBOOK_SCAN_REQUEST.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const folders = (await deps.rootFolderStore.list())
        .filter(({ moduleId }) => moduleId === 'audiobooks')
        .filter(({ id }) => parsed.data.rootFolderId === undefined || id === parsed.data.rootFolderId);
      if (folders.length === 0) {
        res
          .status(404)
          .json({ error: parsed.data.rootFolderId === undefined ? 'no_root_folder' : 'not_found' });
        return;
      }
      const jobs = [];
      for (const { id } of folders) {
        jobs.push({ rootFolderId: id, jobId: await deps.libraryScanTrigger.scan(id) });
      }
      res.status(202).json(AUDIOBOOK_SCAN_STARTED_RESPONSE.parse({ jobs }));
    } catch (error) {
      next(error);
    }
  });

  // One book again: its folder is rescanned, and the grouping that follows
  // updates the book in place — the book keeps its id (#404). A book whose
  // files are all gone has no folder to rescan, and answers as unknown.
  router.post('/:bookId/rescan', async (req, res, next) => {
    try {
      const id = ID_SCHEMA.safeParse(req.params.bookId);
      if (!id.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const target = await deps.store.rescanTarget(id.data);
      if (target === null) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      // A loose file's book sits in the root folder itself: the whole
      // folder's scan is its rescan.
      const jobId =
        target.folder === ''
          ? await deps.libraryScanTrigger.scan(target.rootFolderId)
          : await deps.libraryScanTrigger.scanFolder(target.rootFolderId, target.folder);
      res
        .status(202)
        .json(AUDIOBOOK_SCAN_STARTED_RESPONSE.parse({ jobs: [{ rootFolderId: target.rootFolderId, jobId }] }));
    } catch (error) {
      next(error);
    }
  });

  // The audiobook settings (#404): GET answers the effective settings —
  // the stored rows, or the defaults — and PUT a partial update, omitted
  // fields keeping their stored value, the library scan settings' posture
  // (#647).
  router.get('/settings', async (_req, res, next) => {
    try {
      res.json(await deps.settings.get());
    } catch (error) {
      next(error);
    }
  });

  router.put('/settings', async (req, res, next) => {
    try {
      const parsed = AUDIOBOOK_SETTINGS_REQUEST.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const settings = mergeSettingsUpdate(await deps.settings.get(), parsed.data);
      await deps.settings.set(settings);
      res.json(settings);
    } catch (error) {
      next(error);
    }
  });

  return router;
}