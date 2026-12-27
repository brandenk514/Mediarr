import { Router } from 'express';
import { z } from 'zod';
import {
  LIBRARY_SCAN_LIST_RESPONSE,
  LIBRARY_SCAN_REASON,
  LIBRARY_SCAN_REQUEST,
  LIBRARY_SCAN_STARTED_RESPONSE,
  type LibraryScanDto,
} from '@mediarr/shared';
import type { RootFolderRow, RootFolderStore } from '../root-folders/store.js';
import type { LibraryScanTrigger } from './jobs.js';
import type { LibraryScanRow, LibraryScanStore } from './store.js';

export interface LibraryScanRouteDeps {
  rootFolderStore: Pick<RootFolderStore, 'list' | 'getById'>;
  store: Pick<LibraryScanStore, 'scans'>;
  trigger: LibraryScanTrigger;
}

const ID_SCHEMA = z.string().uuid();

function toDto(folder: RootFolderRow, scan: LibraryScanRow | undefined): LibraryScanDto {
  return {
    rootFolderId: folder.id,
    moduleId: folder.moduleId,
    status: scan?.status ?? null,
    reason: scan?.reason ? LIBRARY_SCAN_REASON.parse(scan.reason) : null,
    startedAt: scan?.startedAt.toISOString() ?? null,
    finishedAt: scan?.finishedAt?.toISOString() ?? null,
    completedAt: scan?.completedAt?.toISOString() ?? null,
    counts: {
      files: scan?.files ?? 0,
      added: scan?.added ?? 0,
      changed: scan?.changed ?? 0,
      moved: scan?.moved ?? 0,
      restored: scan?.restored ?? 0,
      missing: scan?.missing ?? 0,
      unreadable: scan?.unreadable ?? 0,
    },
  };
}

/** Scans of the root folders (issue #637); mounted for admins only. */
export function libraryScanRoutes(deps: LibraryScanRouteDeps): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      const [folders, scans] = await Promise.all([deps.rootFolderStore.list(), deps.store.scans()]);
      const byFolder = new Map(scans.map((scan) => [scan.rootFolderId, scan]));
      res.json(
        LIBRARY_SCAN_LIST_RESPONSE.parse({
          scans: folders.map((folder) => toDto(folder, byFolder.get(folder.id))),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = LIBRARY_SCAN_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const request = parsed.data;
      const folders = (await deps.rootFolderStore.list()).filter((folder) =>
        'moduleId' in request
          ? folder.moduleId === request.moduleId
          : folder.id === request.rootFolderId,
      );
      if (folders.length === 0) {
        res.status(404).json({ error: 'moduleId' in request ? 'no_root_folder' : 'not_found' });
        return;
      }
      const jobs = [];
      for (const { id } of folders) {
        jobs.push({ rootFolderId: id, jobId: await deps.trigger.scan(id) });
      }
      res.status(202).json(LIBRARY_SCAN_STARTED_RESPONSE.parse({ jobs }));
    } catch (error) {
      next(error);
    }
  });

  // The files the last scan did not find are really gone. It runs again and
  // accepts that many, so a disk that fails in the meantime still stops it.
  router.post('/:rootFolderId/confirm-missing', async (req, res, next) => {
    try {
      const id = ID_SCHEMA.safeParse(req.params.rootFolderId);
      if (!id.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      if ((await deps.rootFolderStore.getById(id.data)) === null) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const [scan] = await deps.store.scans(id.data);
      if (scan?.reason !== 'folder_empty' && scan?.reason !== 'many_missing') {
        res.status(409).json({ error: 'nothing_to_confirm' });
        return;
      }
      const jobId = await deps.trigger.confirmMissing(id.data, scan.missing);
      res
        .status(202)
        .json(LIBRARY_SCAN_STARTED_RESPONSE.parse({ jobs: [{ rootFolderId: id.data, jobId }] }));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
