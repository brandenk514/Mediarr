import { eq } from 'drizzle-orm';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';

/** Where a module's naming format is kept. */
export interface NamingFormatStore {
  /** The stored format, or null when nothing was ever PUT. */
  getFormat(): Promise<string | null>;
  setFormat(format: string): Promise<void>;
}

/**
 * A naming format in the generic `settings` table. Keys are dot-namespaced
 * by module, so media types never collide. `label` names the format in the
 * error for a corrupted row.
 */
export function createNamingFormatStore(
  db: MediarrDb,
  key: string,
  label: string,
): NamingFormatStore {
  return {
    async getFormat() {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, key))
        .limit(1);
      if (!row) {
        return null;
      }
      // The value is jsonb and only the naming service writes it, so a
      // non-string means data corruption, not user error.
      if (typeof row.value !== 'string') {
        throw new StoredDataError(
          `invalid_setting.${key}`,
          `Stored ${label}-naming format is not a string`,
        );
      }
      return row.value;
    },

    async setFormat(format) {
      await db
        .insert(schema.settings)
        .values({ key, value: format })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: format, updatedAt: new Date() },
        });
    },
  };
}
