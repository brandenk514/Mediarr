import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { RootFolderModule } from '@mediarr/shared';

/**
 * Minimal persistence surface the root-folder service (issue #22) needs, so
 * path normalization and conflict checks can be tested without a live
 * Postgres (same pattern as MediaServerStore in media-servers/store.ts).
 */
export interface RootFolderRow {
  id: string;
  moduleId: RootFolderModule;
  path: string;
  createdAt: Date;
}

export interface RootFolderStore {
  list(): Promise<RootFolderRow[]>;
  getById(id: string): Promise<RootFolderRow | null>;
  insert(row: { moduleId: RootFolderModule; path: string }): Promise<RootFolderRow>;
  update(
    id: string,
    patch: { moduleId?: RootFolderModule; path?: string },
  ): Promise<RootFolderRow | null>;
  remove(id: string): Promise<boolean>;
}

export function createRootFolderStore(db: MediarrDb): RootFolderStore {
  return {
    async list() {
      return db.select().from(schema.rootFolders);
    },
    async getById(id) {
      const [row] = await db
        .select()
        .from(schema.rootFolders)
        .where(eq(schema.rootFolders.id, id))
        .limit(1);
      return row ?? null;
    },
    async insert(row) {
      const [created] = await db.insert(schema.rootFolders).values(row).returning();
      if (!created) {
        throw new Error('Root folder insert returned no row');
      }
      return created;
    },
    async update(id, patch) {
      const [updated] = await db
        .update(schema.rootFolders)
        .set(patch)
        .where(eq(schema.rootFolders.id, id))
        .returning();
      return updated ?? null;
    },
    async remove(id) {
      const deleted = await db
        .delete(schema.rootFolders)
        .where(eq(schema.rootFolders.id, id))
        .returning();
      return deleted.length > 0;
    },
  };
}