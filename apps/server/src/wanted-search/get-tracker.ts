import type { WantedGetReason, WantedModule } from '@mediarr/shared';

/** How long a failure shows; after that the title just offers Get again. */
const FAILURE_SHOWN_MS = 60 * 60 * 1000;

export type TrackedGet = { state: 'searching' } | { state: 'failed'; reason: WantedGetReason };

/**
 * What the searches that somebody asked for are doing (#595). In memory: a
 * restart ends every search, and what lasts is in the database, which is the
 * grabs and the queue of the sweep.
 */
export interface GetTracker {
  searching(module: WantedModule, id: string): void;
  /** Null when the title is taken care of: its grab says the rest. */
  finish(module: WantedModule, id: string, reason: WantedGetReason | null): void;
  isSearching(module: WantedModule, id: string): boolean;
  /** Drops the failures of titles that were asked for again. */
  forgetFailures(module: WantedModule, ids: Iterable<string>): void;
  list(module: WantedModule): Map<string, TrackedGet>;
}

export function createGetTracker(now: () => number = Date.now): GetTracker {
  const modules = new Map<WantedModule, Map<string, TrackedGet & { at: number }>>();
  function of(module: WantedModule) {
    let gets = modules.get(module);
    if (gets === undefined) {
      gets = new Map();
      modules.set(module, gets);
    }
    return gets;
  }
  return {
    searching(module, id) {
      of(module).set(id, { state: 'searching', at: now() });
    },
    finish(module, id, reason) {
      if (reason === null) {
        of(module).delete(id);
      } else {
        of(module).set(id, { state: 'failed', reason, at: now() });
      }
    },
    isSearching: (module, id) => of(module).get(id)?.state === 'searching',
    forgetFailures(module, ids) {
      for (const id of ids) {
        if (of(module).get(id)?.state === 'failed') of(module).delete(id);
      }
    },
    list(module) {
      for (const [id, { state, at }] of of(module)) {
        if (state === 'failed' && now() - at > FAILURE_SHOWN_MS) of(module).delete(id);
      }
      return new Map(of(module));
    },
  };
}
