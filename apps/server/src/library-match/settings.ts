import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type MediarrDb } from '@mediarr/db';
import { LIBRARY_MATCH_STEP } from '@mediarr/shared';
import type { Transaction } from '../management/remove.js';

/**
 * Where an older library stands that is to be matched to the media folders
 * (issue #648), one row in the generic settings table. Migration 0055 writes
 * it; an install without the row never had such a library.
 */
export const LIBRARY_MATCH_KEY = 'library.match';

const STORED = z.object({
  step: LIBRARY_MATCH_STEP,
  matchedAt: z.string().nullable(),
});
export type StoredLibraryMatch = z.infer<typeof STORED>;

const NOTHING_TO_MATCH: StoredLibraryMatch = { step: 'done', matchedAt: null };

export interface LibraryMatchStore {
  get(): Promise<StoredLibraryMatch>;
}

type Queries = MediarrDb | Transaction;

export async function readLibraryMatch(db: Queries): Promise<StoredLibraryMatch> {
  const [row] = await db
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(eq(schema.settings.key, LIBRARY_MATCH_KEY));
  return row === undefined ? NOTHING_TO_MATCH : STORED.parse(row.value);
}

export async function writeLibraryMatch(db: Queries, value: StoredLibraryMatch): Promise<void> {
  await db
    .insert(schema.settings)
    .values({ key: LIBRARY_MATCH_KEY, value })
    .onConflictDoUpdate({
      target: schema.settings.key,
      set: { value, updatedAt: new Date() },
    });
}

/** An admin has seen the result, so nothing has to be known of the old library any more. */
export async function finishLibraryMatch(tx: Transaction): Promise<void> {
  await tx
    .update(schema.settings)
    .set({
      value: sql`jsonb_set(${schema.settings.value}, '{step}', '"done"')`,
      updatedAt: new Date(),
    })
    .where(eq(schema.settings.key, LIBRARY_MATCH_KEY));
  await tx.delete(schema.libraryOldFiles);
}

export const createLibraryMatchStore = (db: MediarrDb): LibraryMatchStore => ({
  get: () => readLibraryMatch(db),
});
