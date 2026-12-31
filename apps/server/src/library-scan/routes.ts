import { Router } from 'express';
import { z } from 'zod';
import {
  LIBRARY_SCAN_LIST_RESPONSE,
  LIBRARY_SCAN_REASON,
  LIBRARY_SCAN_REQUEST,
  LIBRARY_SCAN_SETTINGS_REQUEST,
  LIBRARY_SCAN_STARTED_RESPONSE,
  type LibraryScanDto,
  type LibraryScanSettings,
} from '@mediarr/shared';
import type { RootFolderRow, RootFolderStore } from '../root-folders/store.js';
import type { LibraryScanControl, LibraryScanTrigger } from './jobs.js';
import { mergeSettingsUpdate, type LibraryScanSettingsStore } from './settings.js';
import { NO_FILES, type LibraryScanRow, type LibraryScanStore } from './store.js';

export interface LibraryScanRouteDeps {
  rootFolderStore: Pick<RootFolderStore, 'list' | 'getById'>;
  store: Pick<LibraryScanStore, 'scans' | 'fileCounts'>;
  trigger: LibraryScanTrigger;
  control: LibraryScanControl;
  /** The scan schedule and watching settings (#647). */
  settings: LibraryScanSettingsStore;
  /** Re-applies the Redis scheduler and the folder watcher from the settings
   * (#647): the scheduler is answered for, the watcher's reconcile runs
   * behind it — a large library's first watch pass must not hold the reply. */
  syncSettings(settings: LibraryScanSettings): Promise<void>;
}

const ID_SCHEMA = z.string().uuid();

function toDto(
  folder: RootFolderRow,
  scan: LibraryScanRow | undefined,
  now: Pick<LibraryScanDto, 'waiting' | 'progress' | 'files'>,
): LibraryScanDto {
  // The row of a scan that was cut off, such as by a database that went away,
  // still says `running`. Only `progress` knows whether one is.
  const isCutOff = scan?.status === 'running' && now.progress === null;
  return {
    rootFolderId: folder.id,
    moduleId: folder.moduleId,
    status: isCutOff ? 'stopped' : (scan?.status ?? null),
    reason: isCutOff
      ? 'internal_error'
      : scan?.reason
        ? LIBRARY_SCAN_REASON.parse(scan.reason)
        : null,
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
    ...now,
  };
}

/** Scans of the root folders (issue #637); mounted for admins only. */
export function libraryScanRoutes(deps: LibraryScanRouteDeps): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      const before = deps.control.running();
      const [folders, scans, files, waiting] = await Promise.all([
        deps.rootFolderStore.list(),
        deps.store.scans(),
        deps.store.fileCounts(),
        deps.control.waiting(),
      ]);
      // A scan may start or end while the rows are read.
      const running = [before, deps.control.running()];
      const byFolder = new Map(scans.map((scan) => [scan.rootFolderId, scan]));
      res.json(
        LIBRARY_SCAN_LIST_RESPONSE.parse({
          scans: folders.map((folder) =>
            toDto(folder, byFolder.get(folder.id), {
              waiting: waiting.has(folder.id),
              progress: running.findLast((scan) => scan?.rootFolderId === folder.id)?.progress ?? null,
              files: files.get(folder.id) ?? NO_FILES,
            }),
          ),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  // The schedule and watching settings (#647): one schedule for every media
  // type, and the switch that turns the folder watching off. GET answers the
  // effective settings — the stored row, or the defaults.
  router.get('/settings', async (_req, res, next) => {
    try {
      res.json(await deps.settings.getSettings());
    } catch (error) {
      next(error);
    }
  });

  // Partial update (the backup schedule's #570 posture): omitted fields keep
  // their stored value. The row is stored BEFORE the scheduler and the
  // watcher are re-applied — the settings are the source of truth, so a
  // Redis failure behind a 500 leaves the new settings to be reconciled at
  // the next boot instead of lost.
  router.put('/settings', async (req, res, next) => {
    try {
      const parsed = LIBRARY_SCAN_SETTINGS_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const settings = mergeSettingsUpdate(await deps.settings.getSettings(), parsed.data);
      await deps.settings.setSettings(settings);
      await deps.syncSettings(settings);
      res.json(settings);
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

  // Ends a scan that is running or waiting (#645). It ends a moment later, and
  // no file is marked as missing, unless it was doing that already: then it
  // completes, and only its `reason` tells.
  router.post('/:rootFolderId/stop', async (req, res, next) => {
    try {
      const id = ID_SCHEMA.safeParse(req.params.rootFolderId);
      if (!id.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      if (!(await deps.control.stop(id.data))) {
        res.status(409).json({ error: 'not_running' });
        return;
      }
      res.status(202).json({});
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
