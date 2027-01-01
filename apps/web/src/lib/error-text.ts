import type { TFunction } from 'i18next';
import {
  BOOK_SEND_FAILURE,
  MEDIA_REQUEST_PENDING_LIMIT,
  WANTED_GET_REASON,
  WATCHLIST_LIMIT,
  type BookSendFailure,
  type EmailFailure,
  type WantedGetReason,
} from '@mediarr/shared';
import { ApiError } from './api';
import type { DiscoverType } from './discover';
import { UnreadableBookError } from './reader/unreadable-book-error';
import { UnplayableError } from './unplayable-error';

/** What the server's static reason codes mean, for the controls of a title. */

/** Null when the answer has none, such as one from a proxy in front of the server. */
export function errorCode({ body }: ApiError): string | null {
  const { error } = (body ?? {}) as { error?: unknown };
  return typeof error === 'string' ? error : null;
}

export function otherErrorText(t: TFunction, error: unknown): string {
  return error instanceof ApiError
    ? t('errors.request', { status: error.status })
    : t('errors.unknown');
}

/** For monitoring, the quality profile and the TMDB match. */
export function manageErrorText(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    switch (errorCode(error)) {
      case 'tmdb_id_conflict':
        return t('errors.matchTaken');
      // Somebody else matched it since this pop-up loaded.
      case 'already_matched':
      case 'match_changed':
        return t('errors.matchChanged');
      case 'provider_not_configured':
        return t('errors.noTmdb');
      case 'unknown_profile':
        return t('errors.profileGone');
    }
    if (error.status === 404) return t('errors.gone');
  }
  return otherErrorText(t, error);
}

/** Why a video does not play (#608). */
export function playbackErrorText(t: TFunction, error: unknown): string {
  if (error instanceof UnplayableError) return t('play.failed.browser');
  if (error instanceof ApiError) {
    switch (errorCode(error)) {
      case 'not_found':
        return t('errors.gone');
      case 'no_file':
        return t('play.failed.noFile');
      case 'file_gone':
        return t('play.failed.fileGone');
      case 'file_unreadable':
        return t('play.failed.damaged');
      case 'format_not_supported':
        return t('play.failed.format');
      case 'tool_missing':
        return t('play.failed.toolMissing');
      case 'conversion_busy':
        return t('play.failed.conversionBusy');
      case 'conversion_failed':
        return t('play.failed.conversionFailed');
      case 'conversion_slow':
        return t('play.failed.conversionSlow');
      case 'conversion_folder':
        return t('play.failed.conversionFolder');
      case 'disk_full':
        return t('play.failed.diskFull');
      case 'file_unreachable':
        return t('play.failed.unreachable');
      // From here on, only admins are told.
      case 'file_outside_root_folder':
        return t('play.failed.outsideFolders');
      case 'file_not_found':
      case 'not_a_file':
        return t('play.failed.notThere');
      case 'file_not_readable':
        return t('play.failed.noPermission');
      case 'folder_unresponsive':
      case 'folder_busy':
        return t('play.failed.folderSilent');
      case 'file_io_error':
        return t('play.failed.disk');
    }
  }
  return otherErrorText(t, error);
}

/** Why a book does not open (#440). */
export function readErrorText(t: TFunction, error: unknown): string {
  if (error instanceof UnreadableBookError) {
    return error.code === 'protected' ? t('read.failed.protected') : t('read.failed.damaged');
  }
  return playbackErrorText(t, error);
}

/** Why music does not play (#613). */
export function listenErrorText(t: TFunction, error: unknown): string {
  if (error instanceof UnplayableError) return t('listen.failed.track');
  if (error instanceof ApiError) {
    switch (errorCode(error)) {
      case 'file_unreadable':
      case 'format_not_supported':
      case 'conversion_failed':
        return t('listen.failed.track');
      case 'conversion_busy':
      case 'conversion_slow':
        return t('listen.failed.busy');
      case 'conversion_folder':
        return t('listen.failed.folder');
      case 'disk_full':
        return t('listen.failed.diskFull');
      case 'tool_missing':
        return t('listen.failed.toolMissing');
    }
  }
  return playbackErrorText(t, error);
}

/** False when the same thing would happen again. */
export function isWorthRetrying(error: unknown): boolean {
  const code = error instanceof ApiError ? errorCode(error) : null;
  return code === null || !['not_found', 'no_file', 'format_not_supported'].includes(code);
}

/** Why a title could not be removed from the library (#521). */
export function removeErrorText(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    switch (errorCode(error)) {
      case 'has_file':
        return t('errors.removeHasFiles');
      case 'download_running':
        return t('errors.removeDownloading');
    }
    if (error.status === 404) return t('errors.gone');
  }
  return otherErrorText(t, error);
}

/** Why something could not be requested, approved, declined or taken back (#344). */
export function requestErrorText(t: TFunction, error: unknown, type: DiscoverType): string {
  const code = error instanceof ApiError ? errorCode(error) : null;
  return (code === null ? null : requestReasonText(t, code, type)) ?? otherErrorText(t, error);
}

/** Why a title could not be put on the watchlist or taken off it (#533). */
export function watchlistErrorText(t: TFunction, error: unknown, type: DiscoverType): string {
  switch (error instanceof ApiError ? errorCode(error) : null) {
    case 'watchlist_full':
      return t('watchlist.full', { count: WATCHLIST_LIMIT });
    case 'provider_not_configured':
      return t('watchlist.noTmdb');
    default:
      // Looking the title up fails as it does for a request.
      return requestErrorText(t, error, type);
  }
}

/** Who knows the titles of each type. Names, the same in every language. */
const SOURCE: Record<DiscoverType, string> = {
  movie: 'TMDB',
  series: 'TMDB',
  album: 'MusicBrainz',
  book: 'Open Library',
};

/** The reason of a failed request (#344) for a code by itself; null for one that is not known here. */
export function requestReasonText(t: TFunction, code: string, type: DiscoverType): string | null {
  const source = SOURCE[type];
  const isVideo = type === 'movie' || type === 'series';
  switch (code) {
    case 'already_requested':
      return t('requests.failed.alreadyRequested');
    case 'already_in_library':
      return t('requests.failed.inLibrary');
    case 'request_limit_reached':
      return t('requests.failed.limit', { count: MEDIA_REQUEST_PENDING_LIMIT });
    case 'title_not_found':
      return t('requests.failed.unknownTitle', { source });
    case 'title_conflict':
      return isVideo ? t('requests.failed.titleConflict') : t('requests.failed.nameConflict');
    case 'unusable_title':
      return t('requests.failed.unusableTitle');
    case 'creator_not_monitored':
      return type === 'book'
        ? t('requests.failed.authorNotMonitored')
        : t('requests.failed.artistNotMonitored');
    case 'not_found':
      return t('requests.failed.gone');
    case 'already_decided':
      return t('requests.failed.decided');
    case 'not_decided':
      return t('requests.failed.notDecided');
    case 'title_not_added':
      return t('requests.failed.notAdded');
    case 'already_grabbed':
      return t('requests.failed.grabbed');
    case 'has_file':
      return t('requests.failed.hasFile');
    case 'download_running':
      return t('requests.failed.downloading');
    case 'provider_not_configured':
      return t('requests.failed.noTmdb');
    case 'rate_limited':
      return t('requests.failed.sourceBusy', { source });
    case 'upstream':
    case 'timeout':
    case 'unreachable':
    case 'invalid_response':
      return t('requests.failed.sourceDown', { source });
    case 'unauthorized':
      return t('requests.failed.tmdbKey');
    case 'forbidden':
      return t('requests.failed.adminsOnly');
    default:
      return null;
  }
}

export function releaseSearchErrorText(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    switch (errorCode(error)) {
      case 'invalid_query':
        return t('errors.releaseQuery');
      case 'indexer_search_unavailable':
        return t('errors.noIndexers');
    }
  }
  return otherErrorText(t, error);
}

/** Why a release could not go to a download client (#29, #252). */
export function grabErrorText(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    switch (errorCode(error)) {
      case 'not_grabbable':
        return t('errors.notGrabbable');
      case 'no_default_client':
        return t('errors.noDefaultClient');
      case 'not_found':
        return t('errors.grabTargetGone');
      // With these three the download client was never reached.
      case 'link_unresolved':
        return t('errors.linkUnresolved');
      case 'solver_unreachable':
        return t('errors.solverUnreachable');
      case 'indexer_unavailable':
        return t('errors.indexerUnavailable');
    }
    if (error.status === 502) return t('errors.clientRefused');
  }
  return otherErrorText(t, error);
}

/** Why Get or Upgrade ended without a download (#595). */
export function wantedReasonText(t: TFunction, reason: WantedGetReason): string {
  switch (reason) {
    case 'nothing_found':
      return t('get.failed.nothingFound');
    case 'some_indexers_failed':
      return t('get.failed.someIndexers');
    case 'indexers_failed':
      return t('get.failed.allIndexers');
    case 'no_indexer':
      return t('errors.noIndexers');
    case 'credential_key_required':
      return t('get.failed.credentialKey');
    case 'no_default_client':
      return t('errors.noDefaultClient');
    case 'client_failed':
      return t('get.failed.client');
    case 'release_refused':
      return t('errors.clientRefused');
    case 'link_unresolved':
      return t('errors.linkUnresolved');
    case 'solver_unreachable':
      return t('errors.solverUnreachable');
    case 'indexer_unavailable':
      return t('errors.indexerUnavailable');
    case 'searches_paused':
      return t('get.failed.searchesPaused');
    case 'no_media_folder':
      return t('get.failed.noMediaFolder');
    case 'no_profile':
      return t('get.failed.profile');
    case 'several_episodes':
      return t('get.failed.severalEpisodes');
    case 'has_file':
      return t('get.failed.hasFile');
    case 'nothing_better_wanted':
      return t('get.failed.goodEnough');
    case 'import_failed':
      return t('get.failed.import');
    case 'gone':
      return t('errors.gone');
    case 'internal_error':
      return t('errors.unknown');
  }
}

/** Why Get, Upgrade or Get all could not start. */
export function wantedErrorText(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    const reason = WANTED_GET_REASON.safeParse(errorCode(error));
    if (reason.success) return wantedReasonText(t, reason.data);
  }
  return otherErrorText(t, error);
}

/** Why an email did not go out (#442). */
export function emailFailureText(t: TFunction, reason: EmailFailure): string {
  switch (reason) {
    case 'not_configured':
      return t('settings.email.failed.notConfigured');
    case 'password_unreadable':
      return t('settings.email.failed.passwordUnreadable');
    case 'unreachable':
      return t('settings.email.failed.unreachable');
    case 'timeout':
      return t('settings.email.failed.timeout');
    case 'encryption_failed':
      return t('settings.email.failed.encryption');
    case 'sign_in_failed':
      return t('settings.email.failed.signIn');
    case 'sender_refused':
      return t('settings.email.failed.sender');
    case 'recipient_refused':
      return t('settings.email.failed.recipient');
    case 'too_large':
      return t('settings.email.failed.tooLarge');
    case 'refused':
      return t('settings.email.failed.refused');
    case 'unconfirmed':
      return t('settings.email.failed.unconfirmed');
    case 'failed':
      return t('settings.email.failed.other');
  }
}

/** Why a book did not go to an e-reader. */
export function bookSendFailureText(t: TFunction, reason: BookSendFailure): string {
  switch (reason) {
    case 'format_not_supported':
      return t('book.send.failed.formatAny');
    case 'too_large':
      return t('book.send.failed.tooLarge');
    case 'ereader_gone':
      return t('book.send.failed.ereaderGone');
    case 'file_gone':
      return t('book.send.failed.fileGone');
    case 'file_unreachable':
      return t('book.send.failed.unreachable');
    case 'interrupted':
      return t('book.send.failed.interrupted');
    default:
      return emailFailureText(t, reason);
  }
}

/** Why sending a book could not start. */
export function bookSendErrorText(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    const code = errorCode(error);
    if (code === 'send_limit_reached') return t('book.send.failed.limit');
    const reason = BOOK_SEND_FAILURE.safeParse(code);
    if (reason.success) return bookSendFailureText(t, reason.data);
  }
  return otherErrorText(t, error);
}
