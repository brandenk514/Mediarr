import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Minimal persistence surface the user-management service (issue #16) needs,
 * so role guards, password re-hashing and session invalidation can be tested
 * without a live Postgres (same pattern as MediaServerStore).
 */
export interface UserRow {
  id: string;
  username: string;
  passwordHash: string;
  role: 'admin' | 'user';
  createdAt: Date;
}

export interface UserStore {
  list(): Promise<UserRow[]>;
  getById(id: string): Promise<UserRow | null>;
  getByUsername(username: string): Promise<UserRow | null>;
  insert(row: { username: string; passwordHash: string; role: 'admin' | 'user' }): Promise<UserRow>;
  updatePassword(id: string, passwordHash: string): Promise<UserRow | null>;
  updateRole(id: string, role: 'admin' | 'user'): Promise<UserRow | null>;
  remove(id: string): Promise<boolean>;
}

export function createUserStore(db: MediarrDb): UserStore {
  return {
    async list() {
      return db.select().from(schema.users);
    },
    async getById(id) {
      const [row] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, id))
        .limit(1);
      return row ?? null;
    },
    async getByUsername(username) {
      const [row] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.username, username))
        .limit(1);
      return row ?? null;
    },
    async insert(row) {
      const [created] = await db.insert(schema.users).values(row).returning();
      if (!created) {
        throw new Error('User insert returned no row');
      }
      return created;
    },
    async updatePassword(id, passwordHash) {
      const [updated] = await db
        .update(schema.users)
        .set({ passwordHash })
        .where(eq(schema.users.id, id))
        .returning();
      return updated ?? null;
    },
    async updateRole(id, role) {
      const [updated] = await db
        .update(schema.users)
        .set({ role })
        .where(eq(schema.users.id, id))
        .returning();
      return updated ?? null;
    },
    async remove(id) {
      const deleted = await db
        .delete(schema.users)
        .where(eq(schema.users.id, id))
        .returning();
      return deleted.length > 0;
    },
  };
}