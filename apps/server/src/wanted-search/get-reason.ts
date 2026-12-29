import type { WantedGetReason } from '@mediarr/shared';
import { DownloadClientError } from '../download-clients/service.js';
import { GrabError } from '../grabs/service.js';
import { IndexerError } from '../indexers/service.js';

/** Why a search that ran came back with nothing to grab (#595). */
export function emptySearchReason(
  { unanswered }: { unanswered: number },
  enabledIndexers: number,
): WantedGetReason {
  if (unanswered === 0) return 'nothing_found';
  return unanswered >= enabledIndexers ? 'indexers_failed' : 'some_indexers_failed';
}

/** What a failed search or grab means to the admin who asked for it. */
export function getReason(error: unknown): WantedGetReason {
  if (error instanceof GrabError) {
    switch (error.code) {
      case 'link_unresolved':
      case 'solver_unreachable':
      case 'indexer_unavailable':
        return error.code;
      case 'no_default_client':
        return 'no_default_client';
      case 'not_found':
        // The title, or the client that was chosen for its module.
        return error.status === 404 ? 'gone' : 'no_default_client';
      // The indexer was edited or removed during the search.
      case 'not_grabbable':
        return 'nothing_found';
    }
  }
  if (error instanceof DownloadClientError) {
    if (error.code === 'add_rejected') return 'release_refused';
    return error.code === 'credential_key_required' ? error.code : 'client_failed';
  }
  if (error instanceof IndexerError && error.code === 'credential_key_required') {
    return error.code;
  }
  return 'internal_error';
}
