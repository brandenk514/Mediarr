import type { MediarrDb } from '@mediarr/db';
import {
  MATCHED_MODULE,
  type LibraryMatchCheck,
  type LibraryMatchDto,
  type LibraryMatchProblem,
  type MatchedModule,
  type RootFolderState,
} from '@mediarr/shared';
import { CodedError } from '../lib/coded-error.js';
import type { LibraryScanControl } from '../library-scan/jobs.js';
import type { LibraryScanStore } from '../library-scan/store.js';
import type { Transaction } from '../management/remove.js';
import type { RootFolderMonitor } from '../root-folders/monitor.js';
import type { RootFolderStore } from '../root-folders/store.js';
import { applyMatch, lockLibrary } from './apply.js';
import { planModule, resultOf, type ModulePlan } from './plan.js';
import {
  finishLibraryMatch,
  readLibraryMatch,
  writeLibraryMatch,
  type LibraryMatchStore,
} from './settings.js';
import type { WorkGate } from './work-gate.js';

const MODULES = MATCHED_MODULE.options;
const LOCK_NOT_AVAILABLE = '55P03';

/** A media folder, and whether what is known about its files is complete. */
export interface FolderState {
  moduleId: MatchedModule;
  path: string;
  state: RootFolderState;
  isScanning: boolean;
  /** The last scan went through the whole folder. */
  isScanned: boolean;
  /** That scan could not open some of the folders in it, whose files nobody knows. */
  hasUnreadable: boolean;
}

export interface LibraryMatchService {
  get(): Promise<LibraryMatchDto>;
  /** What matching would do; changes nothing. */
  check(): Promise<LibraryMatchCheck>;
  match(options: { acceptMissing: boolean; acceptNothingFound?: boolean }): Promise<LibraryMatchDto>;
  startSearches(): Promise<LibraryMatchDto>;
}

export interface LibraryMatchServiceDeps {
  db: MediarrDb;
  store: LibraryMatchStore;
  gate: WorkGate;
  rootFolders: Pick<RootFolderStore, 'list'>;
  monitor: Pick<RootFolderMonitor, 'check'>;
  scans: Pick<LibraryScanStore, 'scans'>;
  control: Pick<LibraryScanControl, 'running' | 'waiting'>;
  /** After the library's rows were changed. */
  onMatched(): Promise<void>;
  now?: () => Date;
}

const isNothingFound = (plans: readonly Pick<ModulePlan, 'summary'>[]) =>
  plans.every(({ summary }) => summary.matched === 0);

/** Whether matching would take the files of a whole media type off the library. */
const findsNothing = (
  plans: readonly Pick<ModulePlan, 'summary'>[],
  problems: readonly LibraryMatchProblem[],
): boolean =>
  problems.some(({ code }) => code === 'nothing_found') ||
  // Every media type with files has a problem then.
  (problems.length > 0 && isNothingFound(plans));

/** The reasons to wait with matching, or to think twice about it. */
export function problemsOf(
  plans: readonly Pick<ModulePlan, 'module' | 'summary' | 'folders'>[],
  mediaFolders: readonly FolderState[],
): LibraryMatchProblem[] {
  const problems: LibraryMatchProblem[] = [];
  for (const { module: moduleId, summary, folders } of plans) {
    // Without titles from before there is nothing to lose.
    if (summary.files === 0) continue;
    const add = (
      code: LibraryMatchProblem['code'],
      path: string | null = null,
      isBlocking = true,
    ) => void problems.push({ code, moduleId, path, isBlocking });
    const own = mediaFolders.filter((folder) => folder.moduleId === moduleId);
    if (own.length === 0) {
      // Somebody may never have wanted their music in Mediarr. But without
      // any folder, nobody has said yet where the files are, and this would
      // only empty the library.
      add('no_media_folder', null, mediaFolders.length === 0);
      continue;
    }
    let isIncomplete = false;
    for (const { path, state, isScanning, isScanned, hasUnreadable } of own) {
      if (state !== 'writable' && state !== 'read_only') add('folder_unreachable', path);
      else if (isScanning) add('scanning', path);
      else if (!isScanned) add('not_scanned', path);
      else {
        // Not blocking: a disk can have a folder that is only for root, such as
        // `lost+found`. Without missing titles it hides nothing of the library.
        if (hasUnreadable && summary.missing.titles > 0) add('partly_unreadable', path, false);
        continue;
      }
      isIncomplete = true;
    }
    if (summary.matched === 0) {
      // Without a scan that is no surprise. Not blocking: the disk may be dead,
      // and the searches would wait for its files for good.
      if (!isIncomplete) add('nothing_found', null, false);
      continue;
    }
    for (const { path, found } of folders) {
      if (found === 0) add('folder_not_found', path, false);
    }
  }
  return problems;
}

export function createLibraryMatchService({
  db,
  store,
  gate,
  rootFolders,
  monitor,
  scans,
  control,
  onMatched,
  now = () => new Date(),
}: LibraryMatchServiceDeps): LibraryMatchService {
  async function folderStates(): Promise<FolderState[]> {
    const [folders, rows, waiting] = await Promise.all([
      rootFolders.list(),
      scans.scans(),
      control.waiting(),
    ]);
    const running = control.running()?.rootFolderId;
    const scanOf = new Map(rows.map((row) => [row.rootFolderId, row]));
    return Promise.all(
      folders.flatMap(({ id, moduleId, path }) => {
        const module = MATCHED_MODULE.safeParse(moduleId);
        if (!module.success) return [];
        return monitor.check(path).then(({ state }) => ({
          moduleId: module.data,
          path,
          state,
          isScanning: id === running || waiting.has(id),
          isScanned: scanOf.get(id)?.status === 'completed',
          hasUnreadable: (scanOf.get(id)?.unreadable ?? 0) > 0,
        }));
      }),
    );
  }

  async function plansOf(reader: MediarrDb | Transaction): Promise<ModulePlan[]> {
    const plans: ModulePlan[] = [];
    // One after the other: a transaction has a single connection.
    for (const module of MODULES) plans.push(await planModule(reader, module));
    return plans;
  }

  const toCheck = (
    plans: readonly ModulePlan[],
    mediaFolders: readonly FolderState[],
  ): LibraryMatchCheck => {
    const problems = problemsOf(plans, mediaFolders);
    return {
      modules: plans.map(({ summary }) => summary).filter(({ files }) => files > 0),
      folders: plans.flatMap(({ folders }) => folders),
      problems,
      findsNothing: findsNothing(plans, problems),
    };
  };

  async function get(): Promise<LibraryMatchDto> {
    const stored = await store.get();
    // It reads the whole library, so only while somebody still has to see it.
    if (stored.step !== 'review') return { ...stored, result: null };
    const modules = [];
    for (const module of MODULES) modules.push(await resultOf(db, module));
    return { ...stored, result: { modules: modules.filter(({ files }) => files > 0) } };
  }

  /** Changes the library while no identification or search uses it. */
  async function change(run: (tx: Transaction) => Promise<void>): Promise<void> {
    const done = await gate.alone(async () => {
      try {
        await db.transaction(async (tx) => {
          await lockLibrary(tx);
          await run(tx);
        });
      } catch (error) {
        const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } };
        if (code === LOCK_NOT_AVAILABLE || cause?.code === LOCK_NOT_AVAILABLE) {
          throw new CodedError(409, 'library_busy');
        }
        throw error;
      }
    });
    if (done === null) throw new CodedError(409, 'library_busy');
  }

  return {
    get,

    async check() {
      return toCheck(await plansOf(db), await folderStates());
    },

    async match({ acceptMissing, acceptNothingFound = false }) {
      const mediaFolders = await folderStates();
      await change(async (tx) => {
        if ((await readLibraryMatch(tx)).step !== 'match') {
          throw new CodedError(409, 'already_matched');
        }
        const plans = await plansOf(tx);
        // Again, and not as the page showed it: a disk may be gone since.
        const problems = problemsOf(plans, mediaFolders);
        if (problems.some(({ isBlocking }) => isBlocking)) {
          throw new CodedError(409, 'match_not_possible');
        }
        if (
          (problems.length > 0 && !acceptMissing) ||
          (findsNothing(plans, problems) && !acceptNothingFound)
        ) {
          throw new CodedError(409, 'match_needs_confirmation');
        }
        await applyMatch(tx, plans);
        await writeLibraryMatch(tx, {
          // Nothing can be missing where nothing was there before.
          step: plans.some(({ summary }) => summary.files > 0) ? 'review' : 'done',
          matchedAt: now().toISOString(),
        });
      });
      await onMatched();
      return get();
    },

    async startSearches() {
      await db.transaction(async (tx) => {
        if ((await readLibraryMatch(tx)).step === 'match') throw new CodedError(409, 'not_matched');
        await finishLibraryMatch(tx);
      });
      return get();
    },
  };
}
