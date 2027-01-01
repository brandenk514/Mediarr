import type { MediarrDb } from '@mediarr/db';
import {
  MATCHED_MODULE,
  type LibrarySourceDto,
  type LibrarySwitchCheck,
  type LibrarySwitchProblem,
  type MatchedModule,
  type RootFolderState,
} from '@mediarr/shared';
import { CodedError } from '../lib/coded-error.js';
import type { LibraryScanControl } from '../library-scan/jobs.js';
import type { LibraryScanStore } from '../library-scan/store.js';
import type { Transaction } from '../management/remove.js';
import type { RootFolderMonitor } from '../root-folders/monitor.js';
import type { RootFolderStore } from '../root-folders/store.js';
import { planModule, resultOf, type ModulePlan } from './plan.js';
import { readLibrarySource, writeLibrarySource, type LibrarySourceStore } from './settings.js';
import { applySwitch, lockLibrary, revertSwitch } from './switch.js';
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

export interface LibrarySourceService {
  get(): Promise<LibrarySourceDto>;
  /** What a switch would do; changes nothing. */
  check(): Promise<LibrarySwitchCheck>;
  switchToFolders(options: { acceptMissing: boolean }): Promise<LibrarySourceDto>;
  switchBack(): Promise<LibrarySourceDto>;
  resumeSearches(): Promise<LibrarySourceDto>;
}

export interface LibrarySourceServiceDeps {
  db: MediarrDb;
  store: LibrarySourceStore;
  gate: WorkGate;
  rootFolders: Pick<RootFolderStore, 'list'>;
  monitor: Pick<RootFolderMonitor, 'check'>;
  scans: Pick<LibraryScanStore, 'scans'>;
  control: Pick<LibraryScanControl, 'running' | 'waiting'>;
  /** After the library's rows were changed; a failure must not undo the switch. */
  onSwitched(to: 'folders' | 'media_server'): Promise<void>;
  now?: () => Date;
}

/** The reasons to wait with the switch, or to think twice about it. */
export function problemsOf(
  plans: readonly Pick<ModulePlan, 'module' | 'summary' | 'folders'>[],
  mediaFolders: readonly FolderState[],
): LibrarySwitchProblem[] {
  const problems: LibrarySwitchProblem[] = [];
  const isNothingFound = plans.every(({ summary }) => summary.matched === 0);
  for (const { module: moduleId, summary, folders } of plans) {
    // Without titles from the media server there is nothing to lose.
    if (summary.files === 0) continue;
    const add = (
      code: LibrarySwitchProblem['code'],
      path: string | null = null,
      isBlocking = true,
    ) => void problems.push({ code, moduleId, path, isBlocking });
    const own = mediaFolders.filter((folder) => folder.moduleId === moduleId);
    if (own.length === 0) {
      // Somebody may never have wanted their music in Mediarr. But without
      // anything that was found, the switch would only empty the library.
      add('no_media_folder', null, isNothingFound);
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
      // Without a scan that is no surprise.
      if (!isIncomplete) add('nothing_found');
      continue;
    }
    for (const { path, found } of folders) {
      if (found === 0) add('folder_not_found', path, false);
    }
  }
  return problems;
}

export function createLibrarySourceService({
  db,
  store,
  gate,
  rootFolders,
  monitor,
  scans,
  control,
  onSwitched,
  now = () => new Date(),
}: LibrarySourceServiceDeps): LibrarySourceService {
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
  ): LibrarySwitchCheck => ({
    modules: plans.map(({ summary }) => summary).filter(({ files }) => files > 0),
    folders: plans.flatMap(({ folders }) => folders),
    problems: problemsOf(plans, mediaFolders),
  });

  async function get(): Promise<LibrarySourceDto> {
    const stored = await store.get();
    // It reads the whole library, so only while somebody still has to see it.
    if (!stored.searchesPaused) return { ...stored, result: null };
    const modules = [];
    for (const module of MODULES) modules.push(await resultOf(db, module));
    return { ...stored, result: { modules: modules.filter(({ files }) => files > 0) } };
  }

  /** Changes the library while no import, identification or search uses it. */
  async function change(
    to: 'folders' | 'media_server',
    run: (tx: Transaction) => Promise<void>,
  ): Promise<LibrarySourceDto> {
    const done = await gate.alone(async () => {
      try {
        await db.transaction(async (tx) => {
          await lockLibrary(tx);
          if ((await readLibrarySource(tx)).source === to) {
            throw new CodedError(409, 'already_switched');
          }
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
    await onSwitched(to);
    return get();
  }

  return {
    get,

    async check() {
      return toCheck(await plansOf(db), await folderStates());
    },

    async switchToFolders({ acceptMissing }) {
      const mediaFolders = await folderStates();
      return change('folders', async (tx) => {
        const plans = await plansOf(tx);
        // Again, and not as the page showed it: a disk may be gone since.
        const problems = problemsOf(plans, mediaFolders);
        if (problems.some(({ isBlocking }) => isBlocking)) {
          throw new CodedError(409, 'switch_not_possible');
        }
        if (problems.length > 0 && !acceptMissing) {
          throw new CodedError(409, 'switch_needs_confirmation');
        }
        await applySwitch(tx, plans);
        await writeLibrarySource(tx, {
          source: 'folders',
          switchedAt: now().toISOString(),
          // Nothing can be missing where nothing was taken over.
          searchesPaused: plans.some(({ summary }) => summary.files > 0),
        });
      });
    },

    async switchBack() {
      if ((await store.get()).switchedAt === null) throw new CodedError(409, 'never_switched');
      return change('media_server', async (tx) => {
        await revertSwitch(tx);
        await writeLibrarySource(tx, {
          source: 'media_server',
          switchedAt: null,
          searchesPaused: false,
        });
      });
    },

    async resumeSearches() {
      await store.resumeSearches();
      return get();
    },
  };
}
