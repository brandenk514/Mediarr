import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { MediarrDb } from './client.js';
import { bookBooks, musicAlbums, titleNotInterested, titleProgress } from './schema.js';

type Tx = Parameters<Parameters<MediarrDb['transaction']>[0]>[0];

const TITLES = {
  album: { table: musicAlbums, column: 'albumId' },
  book: { table: bookBooks, column: 'bookId' },
} as const;

/**
 * For an import that found the files of a title to belong to another one and
 * is about to delete the old title: what each user did with the old one (#607)
 * goes to the new one. Without this it would be deleted with the title. Where
 * a user has both, the newer one stays. Both titles are locked until the end
 * of the transaction, so nobody can add progress to either in between.
 */
export async function moveTitleProgress(
  tx: Tx,
  type: 'album' | 'book',
  fromId: string,
  toId: string,
): Promise<void> {
  const { table, column } = TITLES[type]; // eslint-disable-line security/detect-object-injection -- one of our own two names
  const found = await tx
    .select({ id: table.id })
    .from(table)
    .where(inArray(table.id, [fromId, toId]))
    .orderBy(table.id)
    .for('update');
  // Either was removed in the meantime, or they are the same.
  if (found.length < 2) return;

  for (const { rows, time } of [
    { rows: titleProgress, time: titleProgress.recordedAt },
    { rows: titleNotInterested, time: titleNotInterested.markedAt },
  ]) {
    const titleId = rows[column]; // eslint-disable-line security/detect-object-injection -- one of our own two names
    const newest = tx
      .selectDistinctOn([rows.userId], { id: rows.id })
      .from(rows)
      .where(inArray(titleId, [fromId, toId]))
      // At the same time, the one that is with the new title already.
      .orderBy(rows.userId, sql`${time} desc`, sql`${titleId} = ${toId} desc`);
    await tx.delete(rows).where(and(inArray(titleId, [fromId, toId]), notInArray(rows.id, newest)));
    await tx
      .update(rows)
      .set({ [column]: toId })
      .where(eq(titleId, fromId));
  }
}
