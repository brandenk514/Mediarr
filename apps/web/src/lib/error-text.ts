import type { TFunction } from 'i18next';
import { ApiError } from './api';

/** What the server's static reason codes mean, for the controls of a title. */

function errorCode({ body }: ApiError): string | null {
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
