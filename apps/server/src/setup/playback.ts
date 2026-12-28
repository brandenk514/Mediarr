import { createProbe } from '../library-details/ffprobe.js';
import { createFileReader } from '../library-details/reader.js';
import { createFileDetailsStore } from '../library-details/store.js';
import { createMediaFileAccess } from '../media-files/access.js';
import { playbackRoutes } from '../playback/routes.js';
import { createPlaybackService, type ModuleAccess } from '../playback/service.js';
import { createPlaybackSessions } from '../playback/sessions.js';
import { createPlaybackStore } from '../playback/store.js';
import { createRootFolderStore } from '../root-folders/store.js';
import type { AppDeps, Routes } from './context.js';

/** Playing video and music from the media folders (issue #606). */
export function setupPlayback(routes: Routes, deps: AppDeps): void {
  const access = createMediaFileAccess({
    rootFolderStore: createRootFolderStore(deps.db),
    gate: deps.fsGate,
  });
  const sessions = createPlaybackSessions();
  // Everyone may open every module until #557 stores who may not; its check
  // belongs here, and then also ends streams that are running.
  const mayOpenModule: ModuleAccess = async (_session, moduleId) =>
    deps.registry.list().some(({ id }) => id === moduleId);
  routes.signedIn(
    '/playback',
    playbackRoutes({
      service: createPlaybackService({
        store: createPlaybackStore(deps.db),
        reader: createFileReader({
          store: createFileDetailsStore(deps.db),
          access,
          probe: createProbe(),
        }),
        access,
        sessions,
        mayOpenModule,
      }),
      sessions,
      access,
      mayOpenModule,
      logger: deps.logger,
    }),
  );
}
