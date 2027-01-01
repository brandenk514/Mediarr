/**
 * Credit resolution shared by the scan and the editing routes (M24,
 * issue #408): an author, narrator or series is found by its exact name
 * or created. Both writers go through this one resolver, so an edit and a
 * scan agree on who is who — the name the fold carries and the name an
 * admin types resolve to the same row, and a repeated name never gets a
 * second row.
 */

import { asc, eq } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import type { Transaction } from '../management/remove.js';

export async function findOrCreateAuthor(tx: Transaction, name: string): Promise<string> {
  const [existing] = await tx
    .select({ id: schema.audiobookAuthors.id })
    .from(schema.audiobookAuthors)
    .where(eq(schema.audiobookAuthors.name, name))
    .orderBy(asc(schema.audiobookAuthors.createdAt), asc(schema.audiobookAuthors.id))
    .limit(1);
  if (existing !== undefined) return existing.id;
  const [created] = await tx.insert(schema.audiobookAuthors).values({ name }).returning();
  if (created === undefined) throw new Error('Audiobook author insert returned no row');
  return created.id;
}

export async function findOrCreateNarrator(tx: Transaction, name: string): Promise<string> {
  const [existing] = await tx
    .select({ id: schema.audiobookNarrators.id })
    .from(schema.audiobookNarrators)
    .where(eq(schema.audiobookNarrators.name, name))
    .orderBy(asc(schema.audiobookNarrators.createdAt), asc(schema.audiobookNarrators.id))
    .limit(1);
  if (existing !== undefined) return existing.id;
  const [created] = await tx.insert(schema.audiobookNarrators).values({ name }).returning();
  if (created === undefined) throw new Error('Audiobook narrator insert returned no row');
  return created.id;
}

export async function findOrCreateSeries(tx: Transaction, name: string): Promise<string> {
  const [existing] = await tx
    .select({ id: schema.audiobookSeries.id })
    .from(schema.audiobookSeries)
    .where(eq(schema.audiobookSeries.name, name))
    .orderBy(asc(schema.audiobookSeries.createdAt), asc(schema.audiobookSeries.id))
    .limit(1);
  if (existing !== undefined) return existing.id;
  const [created] = await tx.insert(schema.audiobookSeries).values({ name }).returning();
  if (created === undefined) throw new Error('Audiobook series insert returned no row');
  return created.id;
}