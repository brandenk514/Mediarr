import type { TFunction } from 'i18next';
import { WANTED_GET_REASON, type WantedGetReason } from '@mediarr/shared';
import { ApiError } from './api';
import { UnreadableBookError } from './reader/unreadable-book-error';
import { UnplayableError } from './unplayable-error';

/** What the server's static reason codes mean, for the controls of a title. */

/** Null when the answer has none, such as one from a proxy in front of the server. */
export function errorCode({ body }: ApiError): string | null {
  const { error } = (body ?? {}) as { error?: unknown };
  return typeof error === 'string' ? error : null;
}

function otherErrorText(t: TFunction, error: unknown): string {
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
