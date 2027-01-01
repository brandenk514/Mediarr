import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { EMAIL_SETTINGS_DTO } from '@mediarr/shared';
import { schema, type MediarrDb } from '@mediarr/db';

/** The mail server (issue #442), in the generic settings table. */
export const EMAIL_SETTINGS_KEY = 'email.server';

const STORED = EMAIL_SETTINGS_DTO.extend({
  /** Encrypted with CREDENTIAL_KEY; null without a username. */
  password: z.string().nullable(),
});
export type StoredEmailSettings = z.infer<typeof STORED>;

export interface EmailSettingsStore {
  /** Null while there is no mail server. */
  get(): Promise<StoredEmailSettings | null>;
  set(settings: StoredEmailSettings): Promise<void>;
  clear(): Promise<void>;
}

export function createEmailSettingsStore(db: MediarrDb): EmailSettingsStore {
  const { settings } = schema;
  return {
    async get() {
      const [row] = await db
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, EMAIL_SETTINGS_KEY));
      return STORED.safeParse(row?.value).data ?? null;
    },
    async set(value) {
      await db
        .insert(settings)
        .values({ key: EMAIL_SETTINGS_KEY, value })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
    },
    async clear() {
      await db.delete(settings).where(eq(settings.key, EMAIL_SETTINGS_KEY));
    },
  };
}
