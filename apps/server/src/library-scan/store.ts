import {
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  sql,
  type SQL,
} from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type {
  LibraryFileCounts,
  LibraryFileReason,
  LibraryFileState,
  LibraryScanCounts,
  LibraryScanReason,
  RootFolderModule,
} from '@mediarr/shared';

const { libraryFiles, libraryScans, rootFolders } = schema;

export interface ScanRootFolder {
  id: string;
  moduleId: RootFolderModule;
  path: string;
}

export interface LibraryFileRow {
  id: string;
  module: RootFolderModule;
  path: string;
  size: number;
  modifiedAt: Date;
  inode: string;
  device: string;
  state: LibraryFileState;
  reason: string | null;
  missingSince: Date | null;
  goneAt: Date | null;
}

/** Everything a scan writes about a file that is there. */
export interface LibraryFileFacts {
  rootFolderId: string;
  module: RootFolderModule;
  path: string;
  size: number;
  modifiedAt: Date;
  inode: string;
  device: string;
  state: LibraryFileState;
  reason: LibraryFileReason | null;
}

export type LibraryFileUpdate = LibraryFileFacts & {
  id: string;
  /** The state the new one was decided from. */
  readState: LibraryFileState;
};

/** A row whose file may have been moved, with the folder it was in. */
export interface MoveCandidate extends LibraryFileRow {
  rootFolderId: string;
  rootPath: string;
}

export interface FinishedScan {
  finishedAt: Date;
  reason: LibraryScanReason | null;
  counts: LibraryScanCounts;
}

export interface LibraryScanRow extends LibraryScanCounts {
  rootFolderId: string;
  status: 'running' | 'completed' | 'stopped';
  reason: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  completedAt: Date | null;
}

/** What the scanner reads and writes (issue #637). */
export interface LibraryScanStore {
  rootFolder(id: string): Promise<ScanRootFolder | null>;
  /** The latest scans; without an id, those of all root folders. */
  scans(rootFolderId?: string): Promise<LibraryScanRow[]>;
  begin(rootFolderId: string, startedAt: Date): Promise<void>;
  finish(rootFolderId: string, scan: FinishedScan): Promise<void>;
  /** For a scan that still says `running` and is not: an admin stopped it. */
  endCutOff(rootFolderId: string, finishedAt: Date): Promise<void>;
  /** The files that are not missing, by state, for each root folder that has any. */
  fileCounts(): Promise<Map<string, LibraryFileCounts>>;
  /** How many files of the root folder are not missing. */
  countPresent(rootFolderId: string): Promise<number>;
  /** The rows of the root folder, or of one folder in it, by the bytes of their paths. */
  files(rootFolderId: string, folder: string): AsyncIterable<LibraryFileRow>;
  /**
   * Rows no scan has written since `before` that share an inode, or that are in
   * the same root folder with the same size and file name.
   */
  moveCandidates(query: {
    rootFolderId: string;
    module: RootFolderModule;
    inodes: string[];
    names: Array<{ size: number; name: string }>;
    before: Date;
  }): Promise<MoveCandidate[]>;
  /** Leaves out paths that have a row by now, such as a download just imported. */
  insert(files: LibraryFileFacts[], seenAt: Date): Promise<number>;
  /**
   * Also clears the missing marks. A row whose state is no longer `readState`
   * keeps its state and reason: a scan can hold an update back for minutes, and
   * what identified, ignored or released the file meanwhile knows better.
   * Unless the file changes its module, which only an ignored one outlasts.
   */
  update(files: LibraryFileUpdate[], seenAt: Date): Promise<void>;
  /**
   * Records a file an import just placed (#639), with the facts of its own
   * walk, so the next scan of the root folder recognizes it and adds it not
   * a second time. An existing row at the path takes the file's current
   * facts and loses its missing marks; the state and reason stay — the
   * import's link step settles those with setPlacedState. Answers the row's
   * id.
   */
  recordPlaced(
    file: Omit<LibraryFileFacts, 'state' | 'reason'>,
    seenAt: Date,
  ): Promise<string>;
  /**
   * Settles the identification of a placed file (#639): `identified` when
   * the import linked it to its module row, `unidentified` with its reason
   * when nothing tracked matched. A row an admin ignored keeps its state —
   * that choice outlasts an import.
   */
  setPlacedState(
    id: string,
    state: Extract<LibraryFileState, 'identified' | 'unidentified'>,
    reason: LibraryFileReason | null,
  ): Promise<void>;
  /**
   * Marks files as missing, or as gone when an earlier scan missed them too, in
   * one step. Rows written since `startedAt` are left out. False, and nothing
   * marked, when the root folder was edited since it was read.
   */
  mark(marks: {
    rootFolder: ScanRootFolder;
    missing: string[];
    gone: string[];
    startedAt: Date;
  }): Promise<boolean>;
}

const PAGE_SIZE = 1000;

export const NO_FILES: LibraryFileCounts = { identified: 0, unidentified: 0, ignored: 0, new: 0 };

function chunks<T>(items: readonly T[], size = PAGE_SIZE): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    result.push(items.slice(start, start + size));
  }
  return result;
}

const FILE_COLUMNS = {
  id: libraryFiles.id,
  module: libraryFiles.module,
  path: libraryFiles.path,
  size: libraryFiles.size,
  modifiedAt: libraryFiles.modifiedAt,
  inode: libraryFiles.inode,
  device: libraryFiles.device,
  state: libraryFiles.state,
  reason: libraryFiles.reason,
  missingSince: libraryFiles.missingSince,
  goneAt: libraryFiles.goneAt,
};

export function createLibraryScanStore(db: MediarrDb): LibraryScanStore {
  return {
    async rootFolder(id) {
      const [row] = await db
        .select({ id: rootFolders.id, moduleId: rootFolders.moduleId, path: rootFolders.path })
        .from(rootFolders)
        .where(eq(rootFolders.id, id));
      return row ?? null;
    },

    async scans(rootFolderId) {
      return db
        .select()
        .from(libraryScans)
        .where(rootFolderId === undefined ? undefined : eq(libraryScans.rootFolderId, rootFolderId));
    },

    async begin(rootFolderId, startedAt) {
      const running = {
        status: 'running' as const,
        reason: null,
        startedAt,
        finishedAt: null,
        files: 0,
        added: 0,
        changed: 0,
        moved: 0,
        restored: 0,
        missing: 0,
        unreadable: 0,
      };
      await db
        .insert(libraryScans)
        .values({ rootFolderId, ...running })
        .onConflictDoUpdate({ target: libraryScans.rootFolderId, set: running });
    },

    async finish(rootFolderId, { finishedAt, reason, counts }) {
      await db
        .update(libraryScans)
        .set({
          status: reason === null ? 'completed' : 'stopped',
          reason,
          finishedAt,
          ...(reason === null ? { completedAt: finishedAt } : {}),
          ...counts,
        })
        .where(eq(libraryScans.rootFolderId, rootFolderId));
    },

    async endCutOff(rootFolderId, finishedAt) {
      await db
        .update(libraryScans)
        .set({ status: 'stopped', reason: 'stopped_by_admin', finishedAt })
        .where(
          and(eq(libraryScans.rootFolderId, rootFolderId), eq(libraryScans.status, 'running')),
        );
    },

    async fileCounts() {
      const rows = await db
        .select({
          rootFolderId: libraryFiles.rootFolderId,
          state: libraryFiles.state,
          files: count(),
        })
        .from(libraryFiles)
        .where(isNull(libraryFiles.missingSince))
        .groupBy(libraryFiles.rootFolderId, libraryFiles.state);
      const counts = new Map<string, LibraryFileCounts>();
      for (const { rootFolderId, state, files } of rows) {
        const folder = counts.get(rootFolderId) ?? NO_FILES;
        counts.set(rootFolderId, { ...folder, [state]: files });
      }
      return counts;
    },

    async countPresent(rootFolderId) {
      const [row] = await db
        .select({ present: count() })
        .from(libraryFiles)
        .where(and(eq(libraryFiles.rootFolderId, rootFolderId), isNull(libraryFiles.missingSince)));
      return row?.present ?? 0;
    },

    async *files(rootFolderId, folder) {
      const scope: SQL[] = [eq(libraryFiles.rootFolderId, rootFolderId)];
      if (folder !== '') {
        // '0' is the character after '/'.
        scope.push(gte(libraryFiles.path, `${folder}/`), lt(libraryFiles.path, `${folder}0`));
      }
      let last: string | null = null;
      for (;;) {
        const page: LibraryFileRow[] = await db
          .select(FILE_COLUMNS)
          .from(libraryFiles)
          .where(and(...scope, last === null ? undefined : gt(libraryFiles.path, last)))
          .orderBy(asc(libraryFiles.path))
          .limit(PAGE_SIZE);
        yield* page;
        if (page.length < PAGE_SIZE) return;
        last = page.at(-1)!.path;
      }
    },

    async moveCandidates({ rootFolderId, module, inodes, names, before }) {
      const columns = {
        ...FILE_COLUMNS,
        rootFolderId: libraryFiles.rootFolderId,
        rootPath: rootFolders.path,
      };
      const notSeen = and(eq(libraryFiles.module, module), lt(libraryFiles.lastSeenAt, before));
      // Joined as one value each: a list of hundreds of parameters is compared
      // one by one with every row once Postgres reuses a plan it made while the
      // table was small, and that is how a first scan starts.
      const sameInode = await db
        .select(columns)
        .from(libraryFiles)
        .innerJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
        .innerJoin(
          sql`(select distinct inode from json_array_elements_text(${JSON.stringify(inodes)}::text::json) as e(inode)) n`,
          sql`n.inode = ${libraryFiles.inode}`,
        )
        .where(notSeen);
      // Size and name together: the size alone could match a whole library.
      const sameName = await db
        .select(columns)
        .from(libraryFiles)
        .innerJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
        .innerJoin(
          sql`(select distinct size, name from json_to_recordset(${JSON.stringify(names)}::text::json) as e(size bigint, name text)) n`,
          sql`n.size = ${libraryFiles.size} and n.name = substring(${libraryFiles.path} from '[^/]*$')`,
        )
        .where(and(notSeen, eq(libraryFiles.rootFolderId, rootFolderId)));
      const rows = new Map([...sameInode, ...sameName].map((row) => [row.id, row]));
      return [...rows.values()];
    },

    async insert(files, seenAt) {
      if (files.length === 0) return 0;
      const inserted = await db
        .insert(libraryFiles)
        .values(files.map((file) => ({ ...file, firstSeenAt: seenAt, lastSeenAt: seenAt })))
        .onConflictDoNothing()
        .returning({ id: libraryFiles.id });
      return inserted.length;
    },

    async update(files, seenAt) {
      if (files.length === 0) return;
      const rows = JSON.stringify(
        files.map((file) => ({
          id: file.id,
          root_folder_id: file.rootFolderId,
          module: file.module,
          path: file.path,
          size: file.size,
          modified_at: file.modifiedAt.toISOString(),
          inode: file.inode,
          device: file.device,
          state: file.state,
          reason: file.reason,
          read_state: file.readState,
        })),
      );
      const takesNew = sql`(f.state = n.read_state
        or (f.module <> n.module and f.state <> 'ignored'))`;
      // One statement for all: when a disk is mounted anew its device number
      // may differ, and that changes every row. A path that got a row of its
      // own in the meantime wins over the move.
      await db.execute(sql`
        update library_files f
        set root_folder_id = n.root_folder_id, module = n.module, path = n.path,
          size = n.size, modified_at = n.modified_at, inode = n.inode, device = n.device,
          state = case when ${takesNew} then n.state else f.state end,
          reason = case when ${takesNew} then n.reason else f.reason end,
          -- What it was, or was chosen to be, holds for one kind of media.
          title_id = case when f.module <> n.module then null else f.title_id end,
          choice = case when f.module <> n.module then null else f.choice end,
          candidates = case when f.module <> n.module then null else f.candidates end,
          last_seen_at = ${seenAt.toISOString()}::timestamptz,
          missing_since = null, gone_at = null
        from json_to_recordset(${rows}::text::json) as n(
          id uuid, root_folder_id uuid, module root_folder_module, path text, size bigint,
          modified_at timestamptz, inode text, device text, state library_file_state, reason text,
          read_state library_file_state
        )
        where f.id = n.id and not exists (
          select 1 from library_files o
          where o.root_folder_id = n.root_folder_id and o.path = n.path and o.id <> n.id
        )`);
    },

    async recordPlaced(file, seenAt) {
      const [row] = await db
        .insert(libraryFiles)
        .values({ ...file, firstSeenAt: seenAt, lastSeenAt: seenAt })
        .onConflictDoUpdate({
          target: [libraryFiles.rootFolderId, libraryFiles.path],
          // The facts of the disk win, and a file that is back is not
          // missing; the state and reason stay theirs (#639) — a row a scan
          // identified keeps it, a new one waits at its `new` default until
          // the import's link step settles it.
          set: {
            module: file.module,
            size: file.size,
            modifiedAt: file.modifiedAt,
            inode: file.inode,
            device: file.device,
            lastSeenAt: seenAt,
            missingSince: null,
            goneAt: null,
          },
        })
        .returning({ id: libraryFiles.id });
      if (row === undefined) {
        throw new Error('Placed file record returned no row');
      }
      return row.id;
    },

    async setPlacedState(id, state, reason) {
      await db
        .update(libraryFiles)
        .set({ state, reason })
        .where(and(eq(libraryFiles.id, id), sql`${libraryFiles.state} <> 'ignored'`));
    },

    async mark({ rootFolder, missing, gone, startedAt }) {
      return db.transaction(async (tx) => {
        const [current] = await tx
          .select({ moduleId: rootFolders.moduleId, path: rootFolders.path })
          .from(rootFolders)
          .where(eq(rootFolders.id, rootFolder.id))
          .for('share');
        if (current?.moduleId !== rootFolder.moduleId || current.path !== rootFolder.path) {
          return false;
        }
        const [scan] = await tx
          .select({ completedAt: libraryScans.completedAt })
          .from(libraryScans)
          .where(eq(libraryScans.rootFolderId, rootFolder.id));
        const completedAt = scan?.completedAt?.toISOString() ?? null;
        for (const ids of chunks(missing)) {
          await tx
            .update(libraryFiles)
            .set({
              missingSince: startedAt,
              // The last scan that completed saw it, but had nothing to write.
              lastSeenAt: sql`greatest(${libraryFiles.lastSeenAt}, ${completedAt}::timestamptz)`,
            })
            .where(
              and(
                inArray(libraryFiles.id, ids),
                isNull(libraryFiles.missingSince),
                lt(libraryFiles.lastSeenAt, startedAt),
              ),
            );
        }
        for (const ids of chunks(gone)) {
          await tx
            .update(libraryFiles)
            .set({ goneAt: startedAt })
            .where(
              and(
                inArray(libraryFiles.id, ids),
                isNotNull(libraryFiles.missingSince),
                lt(libraryFiles.missingSince, startedAt),
              ),
            );
        }
        return true;
      });
    },
  };
}
