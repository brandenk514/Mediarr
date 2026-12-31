// The media folders and what the server is doing with them (#645). "Media
// folder" is what the interface calls a root folder.
import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import {
  MATCHED_MODULE,
  type LibraryScanDto,
  type MatchedModule,
  type RootFolderDto,
  type RootFolderModule,
  type RootFolderState,
} from '@mediarr/shared';
import { api, ApiError } from './api';
import { dayTimeText } from './dates';
import { errorCode, otherErrorText } from './error-text';

/** The state of the link that opens the dialog to add a media folder at once. */
export const ADD_MEDIA_FOLDER = 'add-media-folder';

/** While something happens in a folder, and otherwise: polling stops while the page is hidden. */
const BUSY_POLL_MS = 2_000;
const IDLE_POLL_MS = 30_000;

export const isScanning = ({ progress }: LibraryScanDto) => progress !== null;

/** Whether files of this type get a title. Those of the others stay `new`, and nothing is looking them up. */
export const isMatched = (module: RootFolderModule): module is MatchedModule =>
  MATCHED_MODULE.safeParse(module).success;

const isLookingUp = ({ moduleId, files }: LibraryScanDto) => isMatched(moduleId) && files.new > 0;

export function useMediaFolders(enabled = true) {
  return useQuery({
    queryKey: ['root-folders'],
    queryFn: api.rootFolders,
    enabled,
    refetchInterval: IDLE_POLL_MS,
  });
}

export function useLibraryScans(enabled = true) {
  return useQuery({
    queryKey: ['library-scans'],
    queryFn: api.libraryScans,
    enabled,
    refetchInterval: ({ state }) =>
      state.data?.scans.some((scan) => isScanning(scan) || scan.waiting || isLookingUp(scan))
        ? BUSY_POLL_MS
        : IDLE_POLL_MS,
  });
}

/** After anything that starts or ends a scan, or changes a folder. */
export function refreshMediaFolders(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['root-folders'] }),
    queryClient.invalidateQueries({ queryKey: ['library-scans'] }),
  ]);
}

/** Whether files in the folder can be found and played. Not checked yet is no problem. */
export const isOutOfReach = ({ state }: Pick<RootFolderDto, 'state'>) =>
  state !== 'writable' && state !== 'read_only' && state !== 'unknown';

/** The files a scan did not find, while an admin has to say what that means. */
export function lossToConfirm(scan: LibraryScanDto | undefined): number | null {
  const isAsked = scan?.reason === 'many_missing' || scan?.reason === 'folder_empty';
  return isAsked && !isScanning(scan) && !scan.waiting && scan.counts.missing > 0
    ? scan.counts.missing
    : null;
}

/** Every file that is there, whatever is known about it. */
export const filesInFolder = ({ files }: LibraryScanDto) =>
  files.identified + files.unidentified + files.ignored + files.new;

export function progressText(t: TFunction, scan: LibraryScanDto): string {
  const { checked, total } = scan.progress ?? { checked: 0, total: null };
  // New files come on top of those that were there before.
  return total === null || checked > total
    ? t('settings.infrastructure.folders.checked', { count: checked })
    : t('settings.infrastructure.folders.checkedOf', { checked, count: total });
}

function lastScanText(t: TFunction, scan: LibraryScanDto, language: string): string {
  if (isScanning(scan)) return progressText(t, scan);
  if (scan.waiting) return t('settings.infrastructure.folders.last.waiting');
  if (scan.reason === 'stopped_by_admin') return t('settings.infrastructure.folders.last.stopped');
  if (scan.finishedAt !== null && lossToConfirm(scan) !== null) {
    return t('settings.infrastructure.folders.last.notFound', {
      when: dayTimeText(scan.finishedAt, language),
      count: scan.counts.missing,
    });
  }
  if (scan.reason === 'internal_error' || scan.reason === 'folder_changed') {
    return t('settings.infrastructure.folders.last.failed');
  }
  if (scan.completedAt === null) return t('settings.infrastructure.folders.last.never');
  const when = dayTimeText(scan.completedAt, language);
  // The counts are those of the last scan, which was not this one.
  if (scan.reason !== null) return t('settings.infrastructure.folders.last.scanned', { when });
  if (scan.counts.added > 0) {
    return t('settings.infrastructure.folders.last.added', { when, count: scan.counts.added });
  }
  return scan.counts.missing > 0
    ? t('settings.infrastructure.folders.last.missing', { when, count: scan.counts.missing })
    : t('settings.infrastructure.folders.last.nothingNew', { when });
}

/** "27 files in your library. Scanned today at 4:00 AM, 1 new" */
export function folderFactsText(t: TFunction, scan: LibraryScanDto, language: string): string {
  return t('settings.infrastructure.folders.facts', {
    files: t('settings.infrastructure.folders.inLibrary', { count: scan.files.identified }),
    last: lastScanText(t, scan, language),
  });
}

/** "31 of 115 music files are gone from /media/music" */
export function lossText(
  t: TFunction,
  module: RootFolderModule,
  { missing, count, path }: { missing: number; count: number; path: string },
): string {
  switch (module) {
    case 'tv':
      return t('settings.infrastructure.folders.loss.tv', { missing, count, path });
    case 'movies':
      return t('settings.infrastructure.folders.loss.movies', { missing, count, path });
    case 'music':
      return t('settings.infrastructure.folders.loss.music', { missing, count, path });
    case 'books':
      return t('settings.infrastructure.folders.loss.books', { missing, count, path });
    case 'audiobooks':
      return t('settings.infrastructure.folders.loss.audiobooks', { missing, count, path });
  }
}

/** What an unreachable folder means for its titles. */
export function outOfReachText(t: TFunction, module: RootFolderModule): string {
  switch (module) {
    case 'tv':
      return t('settings.infrastructure.folders.outOfReach.tv');
    case 'movies':
      return t('settings.infrastructure.folders.outOfReach.movies');
    case 'music':
      return t('settings.infrastructure.folders.outOfReach.music');
    case 'books':
      return t('settings.infrastructure.folders.outOfReach.books');
    case 'audiobooks':
      return t('settings.infrastructure.folders.outOfReach.audiobooks');
  }
}

/** What is wrong with a media folder; null when nothing is. */
export function folderStateText(t: TFunction, state: RootFolderState): string | null {
  switch (state) {
    case 'writable':
      return null;
    case 'read_only':
      return t('settings.infrastructure.folders.state.readOnly');
    case 'not_found':
      return t('settings.infrastructure.folders.state.notFound');
    case 'not_a_directory':
      return t('settings.infrastructure.folders.state.notAFolder');
    case 'no_permission':
      return t('settings.infrastructure.folders.state.noPermission');
    case 'unresponsive':
      return t('settings.infrastructure.folders.state.noAnswer');
    case 'io_error':
      return t('settings.infrastructure.folders.state.diskError');
    case 'unknown':
      return t('settings.infrastructure.folders.state.notChecked');
  }
}

/** Why a media folder could not be saved, checked, scanned or removed. */
export function folderErrorText(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    switch (errorCode(error)) {
      case 'invalid_path':
      case 'invalid_request':
        return t('settings.infrastructure.folders.failed.path');
      case 'path_conflict':
        return t('settings.infrastructure.folders.failed.taken');
      case 'path_overlap':
        return t('settings.infrastructure.folders.failed.overlap');
      case 'path_not_found':
        return t('settings.infrastructure.folders.state.notFound');
      case 'not_a_directory':
        return t('settings.infrastructure.folders.state.notAFolder');
      case 'path_not_readable':
        return t('settings.infrastructure.folders.state.noPermission');
      case 'path_unresponsive':
        return t('settings.infrastructure.folders.state.noAnswer');
      case 'path_io_error':
        return t('settings.infrastructure.folders.state.diskError');
      case 'path_not_checked':
        return t('settings.infrastructure.folders.failed.notChecked');
      case 'nothing_to_confirm':
      case 'not_running':
        return t('settings.infrastructure.folders.failed.changed');
      case 'no_root_folder':
        return t('settings.infrastructure.folders.failed.none');
    }
    if (error.status === 404) return t('settings.infrastructure.folders.failed.gone');
  }
  return otherErrorText(t, error);
}
