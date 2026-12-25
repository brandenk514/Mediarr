import { MUSIC_NAMING_DEFAULT_FORMAT, parseMusicNamingFormat } from '@mediarr/shared';
import { renderMusicTrackFileName } from '@mediarr/module-music';
import { createNamingService, type NamingService } from '../naming/service.js';
import type { MusicNamingStore } from './store.js';

export { NamingError as MusicNamingError } from '../naming/service.js';

export type MusicNamingService = NamingService<'trackId'>;

/** Music naming (#41): the shared service with the module's own format and renderer. */
export function createMusicNamingService({ store }: { store: MusicNamingStore }): MusicNamingService {
  return createNamingService({
    idField: 'trackId',
    defaultFormat: MUSIC_NAMING_DEFAULT_FORMAT,
    parse: parseMusicNamingFormat,
    store,
    getPreviewRow: (id) => store.getTrackPreviewRow(id),
    notFound: 'track_not_found',
    render: (format, row) =>
      renderMusicTrackFileName(format, {
        artist: row.artistName,
        album: row.albumTitle,
        year: row.year,
        trackNumber: row.trackNumber,
        title: row.title,
      }),
    folder: (row) => row.artistPath,
  });
}
