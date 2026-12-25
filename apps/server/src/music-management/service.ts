import { monitoredToggle } from '../management/service.js';
import type { MusicAdminStore } from './store.js';

export { ManagementError as MusicManagementError } from '../management/service.js';

export interface MusicManagementServiceDeps {
  store: MusicAdminStore;
}

export interface MusicManagementService {
  setArtistMonitored(
    artistId: string,
    monitored: boolean,
  ): Promise<{ artistId: string; monitored: boolean }>;
  setAlbumMonitored(
    albumId: string,
    monitored: boolean,
  ): Promise<{ albumId: string; monitored: boolean }>;
}

export function createMusicManagementService(
  deps: MusicManagementServiceDeps,
): MusicManagementService {
  return {
    setArtistMonitored: monitoredToggle('artistId', 'artist_not_found', (id, monitored) =>
      deps.store.setArtistMonitored(id, monitored),
    ),

    setAlbumMonitored: monitoredToggle('albumId', 'album_not_found', (id, monitored) =>
      deps.store.setAlbumMonitored(id, monitored),
    ),
  };
}
