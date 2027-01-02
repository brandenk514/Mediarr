import { z } from 'zod';
import type { IndexerRelease, WantedModule } from '@mediarr/shared';
import type { GrabService } from '../grabs/service.js';
import { isGrabbableLink } from '../grabs/service.js';
import {
  isGuidBlocked,
  pickBetterRelease,
  searchErrorCode,
  type RankedRelease,
} from '../grabs/release-selection.js';
import { RECENT_IMPORT_GRAB_WINDOW_MS, type DownloadGrabStore } from '../grabs/store.js';
import type { MagnetResolver } from '../indexers/resolver.js';
import type { IndexerSearchService } from '../indexers/search.js';
import type { IndexerStore } from '../indexers/store.js';
import type { Logger } from '../lib/logger.js';
import type { QualityProfileStore } from '../quality-profiles/store.js';
import { emptySearchReason, getReason } from './get-reason.js';
import type { GetTracker } from './get-tracker.js';
import type { GrabLock } from './grab-lock.js';
import { isAsked, type WantedTarget } from './queue.js';

/**
 * The wanted auto-search every module runs (#29, #145, #161, #176; merged in
 * #397): the automatic half of the acquisition chain. Missing items are
 * searched through the indexer fan-out, filtered to releases that name the
 * item, comply with its quality profile and aren't already grabbed — then
 * the best one is pushed through the same grab service the manual flow uses.
 * A module supplies only what differs: which items are missing, what to
 * search for, which releases match, and what the grab is for.
 *
 * Below-cutoff auto-upgrades are deliberately out: the sweep never looks for
 * a better file. An admin can, with Upgrade; Get and Upgrade (get.ts, #595)
 * search and choose with the same code as the sweep.
 */

/** The sweep's cadence — the worker's job schedulers register this. */
export const WANTED_SEARCH_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Most items searched per sweep. Bounded so a large backlog can't hammer
 * the indexers; never-searched items sort first, so the budget rotates
 * through the backlog across sweeps instead of starving behind a block of
 * unmatchable releases.
 */
export const WANTED_SEARCH_BUDGET = 10;

/** How long an item waits before the sweep searches it again. */
export const WANTED_SEARCH_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/** A failed grab keeps its release guid out of auto-search for this long — transient client failures deserve a retry. */
export const FAILED_GRAB_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** What every module's sweep needs; each adds its own store and grab lookups. */
export interface WantedSweepDeps {
  wantedStore: {
    /** Stamps the search time so the cooldown applies; empty input is a no-op. */
    markSearched(ids: string[], at: Date): Promise<void>;
  };
  grabStore: Pick<DownloadGrabStore, 'grabsByGuids' | 'recentlyImportedIds'>;
  grabService: Pick<GrabService, 'grab'>;
  indexerSearch: Pick<IndexerSearchService, 'search'>;
  /** The early bail: no enabled indexer means nothing to search. */
  indexerStore: Pick<IndexerStore, 'list'>;
  profileStore: Pick<QualityProfileStore, 'getById' | 'getDefault'>;
  /**
   * Detail-page magnet resolution (#252): a release whose link the
   * resolver's gate accepts passes the release filter even though
   * isGrabbableLink rejects it — the same check the grab service runs,
   * with no request. Absent = the strict link rule only.
   */
  detailResolver?: Pick<MagnetResolver, 'canResolve'>;
  /** Shared with Get (#595), so that the two never grab for one item at once. */
  grabLock: GrabLock;
  /** Where admins see what became of the items they asked for (#595). */
  getTracker: Pick<GetTracker, 'searching' | 'finish'>;
}

/** The chosen release, as every grab request carries it. */
export type WantedRelease = Pick<
  IndexerRelease,
  'title' | 'downloadUrl' | 'guid' | 'size' | 'seeders' | 'category'
>;

export interface WantedRow {
  lastWantedSearchAt: Date | null;
}

/** What one module's sweep does differently. */
export interface WantedSweep<Row extends WantedRow, Quality> {
  /**
   * The module the sweep searches for — WantedModule, the fixed enum, not
   * the widened RootFolderModule: a module joins the wanted search exactly
   * when its acquisition slice ships (#403's 'audiobooks' has not).
   */
  module: WantedModule;
  /** For the log: "Movie wanted search failed for a movie". */
  label: string;
  item: string;

  /** Items with a grab in flight. */
  inFlightIds(): Promise<Iterable<string>>;
  listWanted(
    now: Date,
    cooldownBefore: Date,
    limit: number,
    excludeIds: ReadonlySet<string>,
  ): Promise<Row[]>;

  id(row: Row): string;
  /** The assigned quality profile; null → the module's default. */
  profileId(row: Row): string | null;
  /** What the log names an item by. */
  logIds(row: Row): Record<string, string>;
  /** What the log names when the profile is unusable, if not the item itself. */
  profileLogIds?(row: Row): Record<string, string>;

  query(row: Row): string;
  /**
   * Whether a release title names this item. A release that can't be parsed
   * to it is never auto-grabbed.
   */
  matches(title: string, row: Row): boolean;
  quality: z.ZodType<Quality>;
  /** The place of a release title's quality in the profile; null when ungraded or not allowed. */
  rank(title: string, qualities: Quality[]): number | null;

  /**
   * Grabs the release for the item. Returns every item the grab fills, when
   * that is more than the one searched for.
   */
  grab(release: WantedRelease, row: Row): Promise<Iterable<string> | void>;

  /** What only a search by hand needs (#595). */
  byHand: {
    /**
     * The item that a release search on a title's page is about (#763), when
     * that page is not the item's own: of a series, the episode in the query.
     */
    itemOf?(titleId: string, query: string): Promise<string | null>;
    getTarget(id: string): Promise<WantedTarget<Row> | null>;
    /** Whether `query` can name the item. The sweep lists no others. */
    isSearchable?(row: Row): boolean;
    /** Whether the profile would replace a file with this stored grade. */
    isUpgrade(stored: unknown, qualities: Quality[], upgradeAllowed: boolean): boolean;
    /** Whether a release is better than a file with this stored grade, for the profile (#763). */
    improvesOn(title: string, stored: unknown, qualities: Quality[]): boolean;
    /**
     * Whether the item keeps its old files beside the new one, like the
     * editions of a book. An upgrade must then improve on all of them.
     */
    keepsOldFiles?: boolean;
    /** Where a stored grade stands, best first; null when it isn't graded. */
    fileRank(stored: unknown): number | null;
    releaseRank(title: string): number | null;
    /**
     * Whether a release fills only this item. An upgrade must not replace the
     * files of others, which may be better than what it brings.
     */
    fillsOnlyThis?(title: string): boolean;
  };
}

export interface WantedSearchSummary {
  /** Items selected for this sweep (after dedupe and the budget). */
  candidates: number;
  searched: number;
  grabbed: number;
  /** Items skipped because they have no usable quality profile. */
  skipped: number;
  /** Per-item failures (search or grab) — one bad item never sinks the sweep. */
  errors: number;
}

/**
 * The allow-list of an assigned profile, or of the default when none is
 * assigned or the assigned one was deleted. Null means unusable: there is no
 * profile, or its stored list is corrupted — the sweep skips rather than
 * grabbing against a profile it can't read.
 */
export async function usableProfile<Quality>(
  store: WantedSweepDeps['profileStore'],
  quality: z.ZodType<Quality>,
  profileId: string | null,
): Promise<{ qualities: Quality[]; upgradeAllowed: boolean } | null> {
  const assigned = profileId === null ? null : await store.getById(profileId);
  const profile = assigned ?? (await store.getDefault());
  const parsed = z.array(quality).safeParse(profile?.qualities);
  return profile && parsed.success
    ? { qualities: parsed.data, upgradeAllowed: profile.upgradeAllowed }
    : null;
}

export interface FoundRelease {
  best: IndexerRelease | null;
  /** How many indexers did not answer. */
  unanswered: number;
}

/** What a release must be beyond what the sweep asks of it: a real upgrade (#595). */
export interface ReleaseRule {
  accepts(title: string): boolean;
}

/** Searches one item and picks the best compliant release, if any. */
export async function findRelease<Row extends WantedRow, Quality>(
  sweep: WantedSweep<Row, Quality>,
  deps: ReleasePickDeps & Pick<WantedSweepDeps, 'indexerSearch'>,
  row: Row,
  qualities: Quality[],
  now: Date,
  rule?: ReleaseRule,
): Promise<FoundRelease> {
  const { results, errors } = await deps.indexerSearch.search({
    query: sweep.query(row),
    mediaType: sweep.module,
  });
  const best = await pickRelease(sweep, deps, row, results, qualities, now, rule);
  return { best, unanswered: errors.length };
}

type ReleasePickDeps = Pick<WantedSweepDeps, 'grabStore' | 'detailResolver'>;

/** The release to take for an item, of those that a search found. */
export async function pickRelease<Row extends WantedRow, Quality>(
  sweep: WantedSweep<Row, Quality>,
  deps: ReleasePickDeps,
  row: Row,
  results: readonly IndexerRelease[],
  qualities: Quality[],
  now: Date,
  rule?: ReleaseRule,
): Promise<IndexerRelease | null> {
  const guids = results
    .map((release) => release.guid)
    .filter((guid): guid is string => guid !== null);
  const existing = await deps.grabStore.grabsByGuids(sweep.module, guids);

  let best: RankedRelease | null = null;
  for (const release of results) {
    if (!sweep.matches(release.title, row)) {
      continue;
    }
    // The link rule (#29) or the resolver's gate (#252): a detail-page
    // link the resolver could handle passes the filter — the same check
    // the grab service runs, with no request. isGrabbableLink stays
    // strict; the gate never fetches.
    const grabbable =
      isGrabbableLink(release.downloadUrl) ||
      (deps.detailResolver !== undefined &&
        (await deps.detailResolver.canResolve(release.downloadUrl)));
    if (!grabbable) {
      continue;
    }
    // Quality-profile enforcement (#110): an ungraded release never
    // auto-grabs — manual grabs bypass this (the user's judgment), the
    // sweep never guesses.
    const rank = sweep.rank(release.title, qualities);
    if (rank === null) {
      continue;
    }
    if (rule !== undefined && !rule.accepts(release.title)) {
      continue;
    }
    // Guid dedupe: a sent or imported grab is never re-grabbed; a failed
    // grab blocks its guid only inside the cooldown, an expired one for
    // good. Guid-less releases can't be deduped — the item's own state
    // (file, in-flight grab) is the guard there.
    if (
      release.guid !== null &&
      isGuidBlocked(existing.get(release.guid), now, FAILED_GRAB_COOLDOWN_MS)
    ) {
      continue;
    }
    best = pickBetterRelease(best, { release, rank });
  }
  return best?.release ?? null;
}

/**
 * Grabs the release unless another search got there first: a search takes long
 * enough for the sweep and Get to look for one item at the same time, and a
 * pack found for one episode can cover the other's (#595). Null when the item
 * is taken, otherwise every item that the grab fills beyond this one.
 */
export async function grabOnce<Row extends WantedRow, Quality>(
  sweep: WantedSweep<Row, Quality>,
  deps: Pick<WantedSweepDeps, 'grabLock'>,
  row: Row,
  release: IndexerRelease,
  isTaken: () => Promise<boolean>,
): Promise<Iterable<string> | null> {
  return deps.grabLock(sweep.module, async () => {
    if (await isTaken()) {
      return null;
    }
    const { title, downloadUrl, guid, size, seeders, category } = release;
    const filled = await sweep.grab({ title, downloadUrl, guid, size, seeders, category }, row);
    return filled ?? [];
  });
}

/**
 * Items the automatic search leaves alone: those with a grab in flight, and
 * those that an import left missing a short while ago (#294). In flight first:
 * a grab can finish importing between the two reads.
 */
export async function shieldedIds<Row extends WantedRow, Quality>(
  sweep: Pick<WantedSweep<Row, Quality>, 'module' | 'inFlightIds'>,
  grabStore: Pick<DownloadGrabStore, 'recentlyImportedIds'>,
  now: Date,
): Promise<Set<string>> {
  const inFlight = await sweep.inFlightIds();
  const since = new Date(now.getTime() - RECENT_IMPORT_GRAB_WINDOW_MS);
  return new Set([...inFlight, ...(await grabStore.recentlyImportedIds(sweep.module, since))]);
}

export async function runWantedSweep<Row extends WantedRow, Quality>(
  sweep: WantedSweep<Row, Quality>,
  deps: WantedSweepDeps,
  logger: Pick<Logger, 'warn'>,
): Promise<WantedSearchSummary> {
  const summary: WantedSearchSummary = {
    candidates: 0,
    searched: 0,
    grabbed: 0,
    skipped: 0,
    errors: 0,
  };
  const now = new Date();

  // No enabled indexer means nothing to search — bail before querying.
  const enabled = (await deps.indexerStore.list()).filter((row) => row.enabled).length;
  if (enabled === 0) {
    return summary;
  }

  // Left out in the query, before its limit: dropped afterwards, they would
  // hold their place at the front of the queue and block everything behind
  // them (#389).
  const targets = await sweep.listWanted(
    now,
    new Date(now.getTime() - WANTED_SEARCH_COOLDOWN_MS),
    WANTED_SEARCH_BUDGET,
    await shieldedIds(sweep, deps.grabStore, now),
  );
  summary.candidates = targets.length;

  // One read per distinct profile, cached for the sweep.
  const profiles = new Map<
    string | null,
    Awaited<ReturnType<typeof usableProfile<Quality>>>
  >();
  const searchedIds: string[] = [];
  // Items an earlier grab of this sweep already covers: the shield was read
  // before it, and searching them again would grab a second pack.
  const coveredIds = new Set<string>();
  for (const row of targets) {
    const id = sweep.id(row);
    if (coveredIds.has(id)) {
      continue;
    }
    // Nobody waits for the outcome of an item that only the sweep is after.
    const tracker = isAsked(row) ? deps.getTracker : null;
    tracker?.searching(sweep.module, id);
    try {
      const profileId = sweep.profileId(row);
      let profile = profiles.get(profileId);
      if (profile === undefined) {
        profile = await usableProfile(deps.profileStore, sweep.quality, profileId);
        profiles.set(profileId, profile);
      }
      if (profile === null) {
        summary.skipped += 1;
        if (tracker !== null) {
          tracker.finish(sweep.module, id, 'no_profile');
          // Otherwise it would stay at the front of the queue for good.
          searchedIds.push(id);
        }
        logger.warn(
          (sweep.profileLogIds ?? sweep.logIds)(row),
          `${sweep.label} wanted search skipped ${sweep.item}: no usable quality profile`,
        );
        continue;
      }
      searchedIds.push(id);
      const found = await findRelease(sweep, deps, row, profile.qualities, now);
      if (found.best !== null) {
        const filled = await grabOnce(
          sweep,
          deps,
          row,
          found.best,
          // The file last: a grab can finish importing between the reads.
          async () =>
            (await shieldedIds(sweep, deps.grabStore, now)).has(id) ||
            (await sweep.byHand.getTarget(id))?.lacksFile !== true,
        );
        if (filled !== null) {
          summary.grabbed += 1;
          for (const filledId of filled) {
            coveredIds.add(filledId);
          }
        }
      }
      summary.searched += 1;
      tracker?.finish(
        sweep.module,
        id,
        found.best === null ? emptySearchReason(found, enabled) : null,
      );
    } catch (error) {
      tracker?.finish(sweep.module, id, getReason(error));
      // One bad item never sinks the sweep; the cooldown keeps the next
      // attempt from hammering whatever failed.
      summary.errors += 1;
      logger.warn(
        { ...sweep.logIds(row), code: searchErrorCode(error) },
        `${sweep.label} wanted search failed for ${sweep.item}`,
      );
    }
  }

  await deps.wantedStore.markSearched(searchedIds, now);
  return summary;
}
