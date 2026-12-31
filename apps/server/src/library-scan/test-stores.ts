import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { createDb, runMigrations, schema, type MediarrDb } from '@mediarr/db';
import type { LibraryFileCounts, LibraryFileState } from '@mediarr/shared';
import {
  createLibraryScanStore,
  NO_FILES,
  type LibraryFileRow,
  type LibraryScanRow,
  type LibraryScanStore,
  type ScanRootFolder,
} from './store.js';

/**
 * The scanner's tests run against memory, and against Postgres as well when
 * TEST_DATABASE_URL is set, as in CI: half of the scanner is SQL.
 */
export type TestFile = LibraryFileRow & {
  rootFolderId: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
};

export interface TestStore {
  store: LibraryScanStore;
  addRootFolder(folder: Omit<ScanRootFolder, 'id'>): Promise<ScanRootFolder>;
  editRootFolder(id: string, patch: Partial<Omit<ScanRootFolder, 'id'>>): Promise<void>;
  removeRootFolder(id: string): Promise<void>;
  setState(id: string, state: LibraryFileState): Promise<void>;
  /** Every row, by path. */
  rows(): Promise<TestFile[]>;
}

const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

export function createMemoryStore(): TestStore {
  const folders = new Map<string, ScanRootFolder>();
  const files = new Map<string, TestFile>();
  const scans = new Map<string, LibraryScanRow>();
  const sorted = () => [...files.values()].sort((a, b) => byBytes(a.path, b.path));
  const at = (rootFolderId: string, path: string) =>
    [...files.values()].find((f) => f.rootFolderId === rootFolderId && f.path === path);

  const store: LibraryScanStore = {
    rootFolder: async (id) => folders.get(id) ?? null,
    scans: async (id) => [...scans.values()].filter((s) => id === undefined || s.rootFolderId === id),
    async begin(rootFolderId, startedAt) {
      scans.set(rootFolderId, {
        rootFolderId,
        status: 'running',
        reason: null,
        startedAt,
        finishedAt: null,
        completedAt: scans.get(rootFolderId)?.completedAt ?? null,
        files: 0,
        added: 0,
        changed: 0,
        moved: 0,
        restored: 0,
        missing: 0,
        unreadable: 0,
      });
    },
    async finish(rootFolderId, { finishedAt, reason, counts }) {
      const scan = scans.get(rootFolderId)!;
      Object.assign(scan, counts, {
        status: reason === null ? 'completed' : 'stopped',
        reason,
        finishedAt,
        completedAt: reason === null ? finishedAt : scan.completedAt,
      });
    },
    async endCutOff(id, finishedAt) {
      const scan = scans.get(id);
      if (scan?.status !== 'running') return;
      Object.assign(scan, { status: 'stopped', reason: 'stopped_by_admin', finishedAt });
    },
    async fileCounts() {
      const counts = new Map<string, LibraryFileCounts>();
      for (const file of sorted()) {
        if (file.missingSince !== null) continue;
        const folder = counts.get(file.rootFolderId) ?? NO_FILES;
        counts.set(file.rootFolderId, { ...folder, [file.state]: folder[file.state] + 1 });
      }
      return counts;
    },
    countPresent: async (id) =>
      sorted().filter((f) => f.rootFolderId === id && f.missingSince === null).length,
    async *files(id, folder) {
      const rows = sorted().filter(
        (f) => f.rootFolderId === id && (folder === '' || f.path.startsWith(`${folder}/`)),
      );
      for (const row of rows) yield { ...row };
    },
    moveCandidates: async ({ rootFolderId, module, inodes, names, before }) =>
      sorted()
        .filter(
          (f) =>
            f.module === module &&
            f.lastSeenAt < before &&
            (inodes.includes(f.inode) || 
              (f.rootFolderId === rootFolderId &&
                names.some(({ size, name }) => size === f.size && f.path.split('/').at(-1) === name))),
        )
        .map((f) => ({ ...f, rootPath: folders.get(f.rootFolderId)!.path })),
    async insert(added, seenAt) {
      let count = 0;
      for (const file of added) {
        if (at(file.rootFolderId, file.path) !== undefined) continue;
        const id = randomUUID();
        files.set(id, {
          id,
          ...file,
          firstSeenAt: seenAt,
          lastSeenAt: seenAt,
          missingSince: null,
          goneAt: null,
        });
        count += 1;
      }
      return count;
    },
    async update(updates, seenAt) {
      for (const { readState, ...update } of updates) {
        const other = at(update.rootFolderId, update.path);
        if (other !== undefined && other.id !== update.id) continue;
        const file = files.get(update.id)!;
        const takesNew =
          file.state === readState || (file.module !== update.module && file.state !== 'ignored');
        const { state, reason } = takesNew ? update : file;
        Object.assign(file, update, {
          state,
          reason,
          lastSeenAt: seenAt,
          missingSince: null,
          goneAt: null,
        });
      }
    },
    async recordPlaced(file, seenAt) {
      const existing = at(file.rootFolderId, file.path);
      if (existing !== undefined) {
        Object.assign(existing, file, {
          lastSeenAt: seenAt,
          missingSince: null,
          goneAt: null,
        });
        return existing.id;
      }
      const id = randomUUID();
      files.set(id, {
        id,
        ...file,
        state: 'new',
        reason: null,
        firstSeenAt: seenAt,
        lastSeenAt: seenAt,
        missingSince: null,
        goneAt: null,
      });
      return id;
    },
    async setPlacedState(id, state, reason) {
      const file = files.get(id);
      if (file === undefined || file.state === 'ignored') return;
      file.state = state;
      file.reason = reason;
    },
    async mark({ rootFolder, missing, gone, startedAt }) {
      const current = folders.get(rootFolder.id);
      if (current?.path !== rootFolder.path || current.moduleId !== rootFolder.moduleId) return false;
      const completedAt = scans.get(rootFolder.id)?.completedAt ?? null;
      for (const id of missing) {
        const file = files.get(id)!;
        if (file.missingSince !== null || file.lastSeenAt >= startedAt) continue;
        file.missingSince = startedAt;
        if (completedAt !== null && completedAt > file.lastSeenAt) file.lastSeenAt = completedAt;
      }
      for (const id of gone) files.get(id)!.goneAt = startedAt;
      return true;
    },
  };

  return {
    store,
    async addRootFolder(folder) {
      const row = { id: randomUUID(), ...folder };
      folders.set(row.id, row);
      return row;
    },
    async editRootFolder(id, patch) {
      folders.set(id, { ...folders.get(id)!, ...patch });
    },
    async removeRootFolder(id) {
      folders.delete(id);
      scans.delete(id);
      for (const file of sorted()) if (file.rootFolderId === id) files.delete(file.id);
    },
    async setState(id, state) {
      files.get(id)!.state = state;
    },
    rows: async () => sorted().map((f) => ({ ...f })),
  };
}

/** Uses a database of its own on the server of `url`, and drops it on `close`. */
export async function openTestDatabase(
  url: string,
): Promise<{ db: MediarrDb; close(): Promise<void> }> {
  const name = `mediarr_test_${randomUUID().replaceAll('-', '')}`;
  const admin = createDb(url);
  await admin.$client.unsafe(`create database ${name}`);
  const own = new URL(url);
  own.pathname = `/${name}`;
  const db = createDb(own.href);
  await runMigrations(db);
  return {
    db,
    async close() {
      await db.$client.end();
      await admin.$client.unsafe(`drop database ${name}`);
      await admin.$client.end();
    },
  };
}

export async function createPostgresStore(db: MediarrDb): Promise<TestStore> {
  const { libraryFiles, rootFolders } = schema;
  await db.delete(rootFolders);
  return {
    store: createLibraryScanStore(db),
    async addRootFolder(folder) {
      const [row] = await db.insert(rootFolders).values(folder).returning();
      return { id: row!.id, moduleId: row!.moduleId, path: row!.path };
    },
    async editRootFolder(id, patch) {
      await db.update(rootFolders).set(patch).where(eq(rootFolders.id, id));
    },
    async removeRootFolder(id) {
      await db.delete(rootFolders).where(eq(rootFolders.id, id));
    },
    async setState(id, state) {
      await db.update(libraryFiles).set({ state }).where(eq(libraryFiles.id, id));
    },
    rows: async () => db.select().from(libraryFiles).orderBy(asc(libraryFiles.path)),
  };
}
