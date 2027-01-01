// Where the library comes from, and the switch from Plex or Jellyfin to the
// media folders (#646). #648 removes it together with the media servers.
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import type { LibrarySwitchProblem, LibrarySwitchTitle, MatchedModule } from '@mediarr/shared';
import { api, ApiError } from './api';
import { errorCode, otherErrorText } from './error-text';
import { moduleLabel } from './module-label';
import type { TitleKind } from './titles';

export const LIBRARY_SOURCE_KEY = ['library-source'];

/** Files that are still looked up can turn out to be titles that seem to be missing. */
const WAITING_POLL_MS = 10_000;

export function useLibrarySource(enabled = true) {
  return useQuery({
    queryKey: LIBRARY_SOURCE_KEY,
    queryFn: api.librarySource,
    enabled,
    refetchInterval: ({ state }) =>
      state.data?.result?.modules.some(({ waiting }) => waiting > 0) ? WAITING_POLL_MS : false,
  });
}

export const SWITCHED_KIND: Record<MatchedModule, TitleKind> = {
  movies: 'movie',
  tv: 'series',
  music: 'album',
  books: 'book',
};

/** "3 of 4 movies found" */
export function foundText(
  t: TFunction,
  module: MatchedModule,
  { found, count }: { found: number; count: number },
): string {
  switch (module) {
    case 'movies':
      return t('settings.infrastructure.switch.check.files.movies', { found, count });
    case 'tv':
      return t('settings.infrastructure.switch.check.files.tv', { found, count });
    case 'music':
      return t('settings.infrastructure.switch.check.files.music', { found, count });
    case 'books':
      return t('settings.infrastructure.switch.check.files.books', { found, count });
  }
}

/** What is known of a title without a file besides its name. */
export function missingFactsText(
  t: TFunction,
  module: MatchedModule,
  { year, files, isMonitored }: LibrarySwitchTitle,
): string {
  return [
    year,
    module === 'tv' && t('settings.infrastructure.switch.missing.episodes', { count: files }),
    module === 'music' && t('settings.infrastructure.switch.missing.tracks', { count: files }),
    !isMonitored && t('settings.infrastructure.switch.missing.notMonitored'),
  ]
    .filter((fact) => fact !== null && fact !== false)
    .join(', ');
}

export function problemText(
  t: TFunction,
  { code, moduleId, path }: LibrarySwitchProblem,
  /** The folders of the media server for this media type. */
  serverPaths: readonly string[],
): string {
  const module = moduleLabel(t, moduleId);
  switch (code) {
    case 'no_media_folder':
      return t('settings.infrastructure.switch.problem.noMediaFolder', { module });
    case 'folder_not_found':
      return t('settings.infrastructure.switch.problem.folderNotFound', { module, path });
    case 'folder_unreachable':
      return t('settings.infrastructure.switch.problem.folderUnreachable', { module, path });
    case 'partly_unreadable':
      return t('settings.infrastructure.switch.problem.partlyUnreadable', { module, path });
    case 'not_scanned':
      return t('settings.infrastructure.switch.problem.notScanned', { module, path });
    case 'scanning':
      return t('settings.infrastructure.switch.problem.scanning', { module, path });
    case 'nothing_found':
      return t('settings.infrastructure.switch.problem.nothingFound', {
        module,
        path: serverPaths.join(', '),
      });
  }
}

export function switchErrorText(t: TFunction, error: unknown): string {
  switch (error instanceof ApiError ? errorCode(error) : null) {
    case 'library_busy':
      return t('settings.infrastructure.switch.failed.busy');
    case 'switch_not_possible':
    case 'switch_needs_confirmation':
      return t('settings.infrastructure.switch.failed.changed');
    case 'already_switched':
    case 'never_switched':
      return t('settings.infrastructure.switch.failed.already');
    default:
      return otherErrorText(t, error);
  }
}
