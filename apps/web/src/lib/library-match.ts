// Matching a library from before Mediarr read the files itself to the media
// folders (#648).
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import type { LibraryMatchProblem, LibraryMatchTitle, MatchedModule } from '@mediarr/shared';
import { api, ApiError } from './api';
import { errorCode, otherErrorText } from './error-text';
import { moduleLabel } from './module-label';
import type { TitleKind } from './titles';

export const LIBRARY_MATCH_KEY = ['library-match'];

/** Files that are still looked up can turn out to be titles that seem to be missing. */
const WAITING_POLL_MS = 10_000;

export function useLibraryMatch(enabled = true) {
  return useQuery({
    queryKey: LIBRARY_MATCH_KEY,
    queryFn: api.libraryMatch,
    enabled,
    refetchInterval: ({ state }) =>
      state.data?.result?.modules.some(({ waiting }) => waiting > 0) ? WAITING_POLL_MS : false,
  });
}

export const MATCHED_KIND: Record<MatchedModule, TitleKind> = {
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
      return t('settings.infrastructure.match.check.files.movies', { found, count });
    case 'tv':
      return t('settings.infrastructure.match.check.files.tv', { found, count });
    case 'music':
      return t('settings.infrastructure.match.check.files.music', { found, count });
    case 'books':
      return t('settings.infrastructure.match.check.files.books', { found, count });
  }
}

/** What is known of a title without a file besides its name. */
export function missingFactsText(
  t: TFunction,
  module: MatchedModule,
  { year, files, isMonitored }: LibraryMatchTitle,
): string {
  return [
    year,
    module === 'tv' && t('settings.infrastructure.match.missing.episodes', { count: files }),
    module === 'music' && t('settings.infrastructure.match.missing.tracks', { count: files }),
    !isMonitored && t('settings.infrastructure.match.missing.notMonitored'),
  ]
    .filter((fact) => fact !== null && fact !== false)
    .join(', ');
}

export function problemText(
  t: TFunction,
  { code, moduleId, path }: LibraryMatchProblem,
  /** Where the files of this media type were before. */
  oldPaths: readonly string[],
): string {
  const module = moduleLabel(t, moduleId);
  switch (code) {
    case 'no_media_folder':
      return t('settings.infrastructure.match.problem.noMediaFolder', { module });
    case 'folder_not_found':
      return t('settings.infrastructure.match.problem.folderNotFound', { module, path });
    case 'folder_unreachable':
      return t('settings.infrastructure.match.problem.folderUnreachable', { module, path });
    case 'partly_unreadable':
      return t('settings.infrastructure.match.problem.partlyUnreadable', { module, path });
    case 'not_scanned':
      return t('settings.infrastructure.match.problem.notScanned', { module, path });
    case 'scanning':
      return t('settings.infrastructure.match.problem.scanning', { module, path });
    case 'nothing_found':
      return t('settings.infrastructure.match.problem.nothingFound', {
        module,
        path: oldPaths.join(', '),
      });
  }
}

export function matchErrorText(t: TFunction, error: unknown): string {
  switch (error instanceof ApiError ? errorCode(error) : null) {
    case 'library_busy':
      return t('settings.infrastructure.match.failed.busy');
    case 'match_not_possible':
    case 'match_needs_confirmation':
      return t('settings.infrastructure.match.failed.changed');
    case 'already_matched':
      return t('settings.infrastructure.match.failed.already');
    default:
      return otherErrorText(t, error);
  }
}
