import { createProbe } from '../library-details/ffprobe.js';
import { createFileReader } from '../library-details/reader.js';
import { createFileDetailsStore } from '../library-details/store.js';
import { createMediaFileAccess } from '../media-files/access.js';
import { playbackRoutes } from '../playback/routes.js';
import { createPlaybackPreferencesStore } from '../playback/preferences.js';
import { createPlaybackService } from '../playback/service.js';
import { createPlaybackSessions } from '../playback/sessions.js';
import {
  createPlaybackSettingsStore,
  hardwareRoutes,
  playbackSettingsRoutes,
} from '../playback/settings.js';
import { createPlaybackStore } from '../playback/store.js';
import { createSubtitleReader } from '../playback/subtitles.js';
import { createProgressStore } from '../progress/store.js';
import { createRootFolderStore } from '../root-folders/store.js';
import type { AppDeps, Routes } from './context.js';
import { createModuleAccess } from './module-access.js';

/** Playing video, music and audiobooks from the media folders (issues #606, #418). */
export function setupPlayback(routes: Routes, deps: AppDeps): void {
  const access = createMediaFileAccess({
    rootFolderStore: createRootFolderStore(deps.db),
    gate: deps.fsGate,
  });
  const sessions = createPlaybackSessions();
  const preferences = createPlaybackPreferencesStore(deps.db);
  const settings = createPlaybackSettingsStore(deps.db);
  const mayOpenModule = createModuleAccess(deps);
  const details = createFileDetailsStore(deps.db);
  // Before the rest of /playback, which is for every user.
  routes.admin('/playback/settings', playbackSettingsRoutes(settings));
  routes.admin('/playback/hardware', hardwareRoutes(deps.conversions));
  routes.signedIn(
    '/playback',
    playbackRoutes({
      service: createPlaybackService({
        store: createPlaybackStore(deps.db),
        reader: createFileReader({ store: details, access, probe: createProbe() }),
        details,
        progress: createProgressStore(deps.db),
        access,
        sessions,
        conversions: deps.conversions,
        preferences,
        mayOpenModule,
      }),
      sessions,
      access,
      subtitles: createSubtitleReader({ access }),
      preferences,
      mayOpenModule,
      logger: deps.logger,
    }),
  );
}
