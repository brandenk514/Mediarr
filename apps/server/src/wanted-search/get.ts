import type {
  IndexerRelease,
  WantedGetDto,
  WantedGetReason,
  WantedModule,
} from '@mediarr/shared';
import type { GrabService } from '../grabs/service.js';
import { searchErrorCode } from '../grabs/release-selection.js';
import type { DownloadGrabStore } from '../grabs/store.js';
import type { Logger } from '../lib/logger.js';
import { emptySearchReason, getReason } from './get-reason.js';
import type { GetTracker } from './get-tracker.js';
import type { WantedGetStore, WantedQuery } from './queue.js';
import {
  findRelease,
  grabOnce,
  pickRelease,
  shieldedIds,
  usableProfile,
  WANTED_SEARCH_INTERVAL_MS,
  type ReleaseRule,
  type WantedRow,
  type WantedSweep,
  type WantedSweepDeps,
} from './sweep.js';

/**
 * Get and Upgrade (#595): the search the sweep would do, for one title and
 * right now. "Get all" does not search by itself. It puts the titles at the
 * front of the sweep's queue, so indexers get no more requests than usual.
 */

/** Why a title can't be asked for at all, or not right now. */
export class WantedGetError extends Error {
  constructor(
    readonly status: number,
    readonly code: WantedGetReason,
  ) {
    super(code);
    this.name = 'WantedGetError';
  }
}

export interface WantedGetDeps extends WantedSweepDeps {
  wantedStore: WantedSweepDeps['wantedStore'] &
    Pick<WantedGetStore<unknown>, 'ask' | 'askedIds'>;
  grabStore: Pick<DownloadGrabStore, 'grabsByGuids' | 'openGrabs' | 'recentlyImportedIds'>;
  grabService: Pick<GrabService, 'grab' | 'checkClient'>;
  getTracker: GetTracker;
}

/** One module's side of Get, with its row and quality types closed over. */
export interface ModuleGet {
  exists(id: string): Promise<boolean>;
  /** Fails when no search could lead to a download. */
  checkReady(): Promise<void>;
  /** Searches and grabs. Null when the title is on its way now. */
  run(id: string, upgrade: boolean): Promise<WantedGetReason | null>;
  /**
   * The release that Get would take of these, or Upgrade when the title has
   * its file already (#763). Null when they would take none of them.
   */
  best(
    titleId: string,
    query: string,
    results: readonly IndexerRelease[],
  ): Promise<IndexerRelease | null>;
  /** Returns how many titles wait for the sweep. */
  askForAll(query: WantedQuery): Promise<number>;
  list(): Promise<WantedGetDto[]>;
  tracker: GetTracker;
}

/** Better than the worst file, and no worse than the best: an album can have both. */
function upgradeRule<Row extends WantedRow, Quality>(
  { byHand }: WantedSweep<Row, Quality>,
  files: unknown[],
): ReleaseRule {
  const ranks = files.map(byHand.fileRank).filter((rank) => rank !== null);
  const best = Math.min(...ranks);
  const worst = Math.max(...ranks);
  const rankOf = (title: string) => byHand.releaseRank(title) ?? Infinity;
  return {
    accepts: (title) =>
      rankOf(title) < worst &&
      rankOf(title) <= best &&
      (byHand.fillsOnlyThis?.(title) ?? true),
  };
}

export function createModuleGet<Row extends WantedRow, Quality>(
  sweep: WantedSweep<Row, Quality>,
  deps: WantedGetDeps,
  logger: Pick<Logger, 'warn'>,
): ModuleGet {
  const { module, byHand } = sweep;
  const enabledIndexers = async () =>
    (await deps.indexerStore.list()).filter(({ enabled }) => enabled).length;

  async function search(id: string, upgrade: boolean): Promise<WantedGetReason | null> {
    const startedAt = new Date();
    const target = await byHand.getTarget(id);
    if (target === null) return 'gone';
    const { row, lacksFile, qualities: files } = target;
    if (byHand.isSearchable?.(row) === false) return 'several_episodes';
    if (!upgrade && !lacksFile) return 'has_file';

    const open = (await deps.grabStore.openGrabs(module)).get(id);
    if (open === 'sent') return null;
    // Another release would end the same way. An upgrade may try all the same:
    // nothing else ever looks at the failed import of a title that has a file.
    if (open === 'failed' && !upgrade) return 'import_failed';

    const enabled = await enabledIndexers();
    if (enabled === 0) return 'no_indexer';
    const profile = await usableProfile(deps.profileStore, sweep.quality, sweep.profileId(row));
    if (profile === null) return 'no_profile';
    const { qualities, upgradeAllowed } = profile;
    const wantsBetter = (current: unknown[]) =>
      current.some((file) => byHand.isUpgrade(file, qualities, upgradeAllowed));
    if (upgrade && !wantsBetter(files)) return 'nothing_better_wanted';

    const found = await findRelease(
      sweep,
      deps,
      row,
      qualities,
      startedAt,
      upgrade ? upgradeRule(sweep, files) : undefined,
    );
    const nothing = found.best === null ? emptySearchReason(found, enabled) : null;
    // The sweep searches for missing titles only. If no indexer answered, it
    // should still try at its next chance.
    if (!upgrade && nothing !== 'indexers_failed') {
      await deps.wantedStore.markSearched([id], startedAt);
    }
    if (found.best === null) return nothing;
    const { title } = found.best;
    let skipped: WantedGetReason | null = null;
    await grabOnce(sweep, deps, row, found.best, async () => {
      // In flight first: a grab can finish importing between the two reads.
      const now = (await deps.grabStore.openGrabs(module)).get(id);
      if (now === 'sent' || (now === 'failed' && !upgrade)) return true;
      if ((await deps.grabStore.recentlyImportedIds(module, startedAt)).has(id)) return true;
      const current = await byHand.getTarget(id);
      if (current === null) {
        skipped = 'gone';
        return true;
      }
      if (!upgrade) return !current.lacksFile;
      // A file that arrived meanwhile may be all that the upgrade was for.
      if (wantsBetter(current.qualities) && upgradeRule(sweep, current.qualities).accepts(title)) {
        return false;
      }
      skipped = 'nothing_better_wanted';
      return true;
    });
    return skipped;
  }

  return {
    tracker: deps.getTracker,
    exists: async (id) => (await byHand.getTarget(id)) !== null,

    async checkReady() {
      if ((await enabledIndexers()) === 0) throw new WantedGetError(409, 'no_indexer');
      try {
        await deps.grabService.checkClient();
      } catch (error) {
        const reason = getReason(error);
        if (reason === 'internal_error') throw error;
        throw new WantedGetError(409, reason);
      }
    },

    async run(id, upgrade) {
      try {
        return await search(id, upgrade);
      } catch (error) {
        logger.warn(
          { module, id, code: searchErrorCode(error) },
          `${sweep.label} search by hand failed for ${sweep.item}`,
        );
        return getReason(error);
      }
    },

    async best(titleId, query, results) {
      const id = byHand.itemOf ? await byHand.itemOf(titleId, query) : titleId;
      const target = id === null ? null : await byHand.getTarget(id);
      if (target === null || byHand.isSearchable?.(target.row) === false) return null;
      const { row, lacksFile, qualities: files } = target;
      const profile = await usableProfile(deps.profileStore, sweep.quality, sweep.profileId(row));
      if (profile === null) return null;
      const { qualities, upgradeAllowed } = profile;
      if (!lacksFile && !files.some((file) => byHand.isUpgrade(file, qualities, upgradeAllowed))) {
        return null;
      }
      const rule = lacksFile ? undefined : upgradeRule(sweep, files);
      return pickRelease(sweep, deps, row, results, qualities, new Date(), rule);
    },

    async askForAll(query) {
      const now = new Date();
      const queued = await deps.wantedStore.ask(
        query,
        now,
        // A second press must not send the first ten to the front again.
        new Date(now.getTime() - WANTED_SEARCH_INTERVAL_MS),
        await shieldedIds(sweep, deps.grabStore, now),
      );
      // The others were just searched, so what became of them still holds.
      deps.getTracker.forgetFailures(module, await deps.wantedStore.askedIds(now));
      return queued;
    },

    async list() {
      const items = new Map<string, WantedGetDto>();
      for (const id of await deps.wantedStore.askedIds(new Date())) {
        items.set(id, { id, state: 'queued', reason: null });
      }
      // Read before the grabs: a search that ends in between is then in one of them.
      const tracked = deps.getTracker.list(module);
      const open = await deps.grabStore.openGrabs(module);
      for (const [id, status] of open) {
        items.set(
          id,
          status === 'sent'
            ? { id, state: 'grabbed', reason: null }
            : { id, state: 'failed', reason: 'import_failed' },
        );
      }
      for (const [id, get] of tracked) {
        if (open.get(id) === 'sent') continue;
        items.set(id, { id, state: get.state, reason: get.state === 'failed' ? get.reason : null });
      }
      return [...items.values()];
    },
  };
}

export interface WantedGets {
  get(module: WantedModule, id: string, upgrade: boolean): Promise<WantedGetDto>;
  getAll(module: WantedModule, query: WantedQuery): Promise<number>;
  list(module: WantedModule): Promise<WantedGetDto[]>;
  /** The background job. */
  run(job: WantedGetJob): Promise<void>;
}

export interface WantedGetJob {
  module: WantedModule;
  id: string;
  upgrade: boolean;
}

export function createWantedGets(
  modules: Record<WantedModule, ModuleGet>,
  queue: {
    enqueue(job: WantedGetJob): Promise<void>;
    /** Starts the module's sweep now instead of at its next turn. */
    startSweep(module: WantedModule): Promise<void>;
    /** Why the module's sweep would do nothing now (#646); null when it would search. */
    whyNoSearch(module: WantedModule): Promise<WantedGetReason | null>;
  },
  now: () => number = Date.now,
): WantedGets {
  // eslint-disable-next-line security/detect-object-injection -- a typed module id, never input
  const of = (module: WantedModule) => modules[module];
  /** When "Get all" last started each module's sweep. */
  const sweepStartedAt = new Map<WantedModule, number>();

  /**
   * Once per sweep interval, however often it is pressed: each sweep searches
   * its full budget, and indexers block those who ask too much. The titles of
   * the other presses wait for the scheduled sweep.
   */
  async function startSweep(module: WantedModule): Promise<void> {
    const last = sweepStartedAt.get(module);
    const at = now();
    if (last !== undefined && at - last < WANTED_SEARCH_INTERVAL_MS) return;
    sweepStartedAt.set(module, at);
    try {
      await queue.startSweep(module);
    } catch (error) {
      sweepStartedAt.delete(module);
      throw error;
    }
  }

  return {
    async get(module, id, upgrade) {
      const { exists, checkReady, tracker } = of(module);
      const searching: WantedGetDto = { id, state: 'searching', reason: null };
      if (tracker.isSearching(module, id)) return searching;
      if (!(await exists(id))) throw new WantedGetError(404, 'gone');
      await checkReady();
      // Again, for a second press that came while this one was checking.
      if (tracker.isSearching(module, id)) return searching;
      tracker.searching(module, id);
      try {
        await queue.enqueue({ module, id, upgrade });
      } catch (error) {
        tracker.finish(module, id, null);
        throw error;
      }
      return searching;
    },

    async getAll(module, query) {
      const reason = await queue.whyNoSearch(module);
      if (reason !== null) throw new WantedGetError(409, reason);
      await of(module).checkReady();
      const queued = await of(module).askForAll(query);
      if (queued > 0) await startSweep(module);
      return queued;
    },

    list: (module) => of(module).list(),

    async run({ module, id, upgrade }) {
      const { tracker, run } = of(module);
      // Again after a restart, which forgets what was running.
      tracker.searching(module, id);
      tracker.finish(module, id, await run(id, upgrade));
    },
  };
}
