// Files that Mediarr could not match to a title, and moving files between
// titles (#645).
import type { QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import {
  UNMATCHED_LIST,
  type LibraryFileReason,
  type MatchFilesResponse,
  type RootFolderModule,
  type UnmatchedList,
} from '@mediarr/shared';
import { ApiError } from './api';
import { errorCode, otherErrorText } from './error-text';

/** Which list the page shows, in its address. */
export const LIST_PARAM = 'list';

export const unmatchedAddress = (list: UnmatchedList) =>
  `/settings/unmatched?${LIST_PARAM}=${list}`;

export const parseList = (value: string | null): UnmatchedList | null =>
  UNMATCHED_LIST.safeParse(value).data ?? null;

// The `data-mark`s of the buttons, by which the focus finds them again.
export const MATCH_MARK = 'unmatched-match';
export const SET_ASIDE_MARK = 'unmatched-set-aside';
export const chooseMark = (fileId: string) => `choose-title ${fileId}`;
export const setAsideMark = (fileId: string) => `set-aside ${fileId}`;

/** For "Show more": on to the first of the new rows, once it is drawn. */
export function focusRowSoon(list: () => Element | null | undefined, index: number): void {
  setTimeout(() => list()?.children[index]?.querySelector<HTMLElement>('input, button')?.focus());
}

/** A file can come from any page and go to any other one. */
export const refreshAfterMatch = (queryClient: QueryClient) => queryClient.invalidateQueries();

/** Where the titles of a media type come from. */
export function providerName(t: TFunction, module: RootFolderModule): string {
  switch (module) {
    case 'movies':
    case 'tv':
      return t('unmatched.provider.tmdb');
    case 'music':
      return t('unmatched.provider.musicBrainz');
    case 'books':
      return t('unmatched.provider.openLibrary');
  }
}

export function reasonText(
  t: TFunction,
  module: RootFolderModule,
  reason: LibraryFileReason | null,
): string {
  switch (reason) {
    case 'name_not_utf8':
      return t('unmatched.reasons.badName');
    case 'no_episode_number':
      return t('unmatched.reasons.noEpisode');
    case 'unreadable_file':
      return t('unmatched.reasons.unreadable');
    case 'no_tracked_match':
      return t('unmatched.reasons.notInLibrary');
    case 'no_clear_match':
      return module === 'music'
        ? t('unmatched.reasons.noAlbum')
        : t('unmatched.reasons.noClearMatch');
    case null:
      return t('unmatched.reasons.notLookedAt');
  }
}

/** Why the provider has no part in what a search found. */
export function providerErrorText(t: TFunction, module: RootFolderModule, code: string): string {
  if (code === 'provider_not_configured') return t('unmatched.failed.noKey');
  const provider = providerName(t, module);
  if (code === 'unauthorized') return t('unmatched.failed.badKey');
  if (code === 'rate_limited') return t('unmatched.failed.busy', { provider });
  return t('unmatched.failed.noAnswer', { provider });
}

export function matchErrorText(t: TFunction, module: RootFolderModule, error: unknown): string {
  const code = error instanceof ApiError ? errorCode(error) : null;
  switch (code) {
    case null:
    case 'invalid_request':
    case 'internal_error':
      return otherErrorText(t, error);
    case 'title_not_found':
      return t('unmatched.failed.titleGone');
    case 'title_conflict':
      return t('unmatched.failed.sameName');
    case 'unusable_title':
      return t('unmatched.failed.unusable');
    case 'files_not_found':
    case 'nothing_to_match':
      return t('unmatched.failed.changed');
    case 'files_unreadable':
      return t('unmatched.failed.unreadable');
    default:
      return providerErrorText(t, module, code);
  }
}

/** What a match did, for the message with its Undo. */
export function matchedText(t: TFunction, match: MatchFilesResponse): string {
  const { title, fileIds, withoutEpisode, stoppedMonitoring } = match;
  const parts = [t('unmatched.matched', { title, count: fileIds.length })];
  if (withoutEpisode > 0) parts.push(t('unmatched.withoutEpisode', { count: withoutEpisode }));
  if (stoppedMonitoring.length > 0) {
    parts.push(t('unmatched.stoppedMonitoring', { title: stoppedMonitoring.join(', ') }));
  }
  return parts.join(' ');
}
