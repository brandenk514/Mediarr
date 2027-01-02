import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { ListeningBookmarkDto, ListeningSessionsDto } from '@mediarr/shared';

/**
 * The bookmarks of each user, and when they listened (#417). Every method takes
 * the user it is for, and touches the rows of that user only. Sessions are
 * written by `report` of the progress store, together with the position.
 */

const { audiobooks, titleBookmarks, listeningSessions } = schema;

export interface ListeningStore {
  /** In the order of the book; null when there is no such book. */
  bookmarks(userId: string, audiobookId: string): Promise<ListeningBookmarkDto[] | null>;
  /** Null when there is no such book. */
  addBookmark(
    userId: string,
    audiobookId: string,
    positionMs: number,
    note: string | null,
  ): Promise<ListeningBookmarkDto | null>;
  /** Null when the user has no such bookmark. */
  editBookmark(
    userId: string,
    id: string,
    note: string | null,
  ): Promise<ListeningBookmarkDto | null>;
  /** False when the user has no such bookmark. */
  deleteBookmark(userId: string, id: string): Promise<boolean>;
  /** The latest first; of all books without an `audiobookId`. */
  sessions(
    userId: string,
    audiobookId: string | null,
    limit: number,
    offset: number,
  ): Promise<ListeningSessionsDto>;
  /** False when the user has no such session. */
  deleteSession(userId: string, id: string): Promise<boolean>;
}

const toBookmark = (row: typeof titleBookmarks.$inferSelect): ListeningBookmarkDto => ({
  id: row.id,
  positionMs: row.positionMs,
  note: row.note,
  createdAt: row.createdAt.toISOString(),
});

export function createListeningStore(db: MediarrDb): ListeningStore {
  const isBookmark = (userId: string, id: string) =>
    and(eq(titleBookmarks.userId, userId), eq(titleBookmarks.id, id));

  return {
    async bookmarks(userId, audiobookId) {
      const [book] = await db
        .select({ id: audiobooks.id })
        .from(audiobooks)
        .where(eq(audiobooks.id, audiobookId));
      if (book === undefined) return null;
      const rows = await db
        .select()
        .from(titleBookmarks)
        .where(and(eq(titleBookmarks.userId, userId), eq(titleBookmarks.audiobookId, audiobookId)))
        .orderBy(asc(titleBookmarks.positionMs));
      return rows.map(toBookmark);
    },

    addBookmark: (userId, audiobookId, positionMs, note) =>
      db.transaction(async (tx) => {
        const [book] = await tx
          .select({ durationMs: audiobooks.durationMs })
          .from(audiobooks)
          .where(eq(audiobooks.id, audiobookId))
          .for('key share');
        if (book === undefined) return null;
        // 0 is a length that was never read.
        const inBook = Math.min(positionMs, book.durationMs || positionMs);
        const [row] = await tx
          .insert(titleBookmarks)
          .values({ userId, audiobookId, positionMs: inBook, note })
          .onConflictDoUpdate({
            target: [titleBookmarks.audiobookId, titleBookmarks.userId, titleBookmarks.positionMs],
            set: { note: sql`coalesce(excluded.note, ${titleBookmarks.note})` },
          })
          .returning();
        return toBookmark(row!);
      }),

    async editBookmark(userId, id, note) {
      const [row] = await db
        .update(titleBookmarks)
        .set({ note })
        .where(isBookmark(userId, id))
        .returning();
      return row === undefined ? null : toBookmark(row);
    },

    async deleteBookmark(userId, id) {
      const rows = await db
        .delete(titleBookmarks)
        .where(isBookmark(userId, id))
        .returning({ id: titleBookmarks.id });
      return rows.length > 0;
    },

    async sessions(userId, audiobookId, limit, offset) {
      const wanted = and(
        eq(listeningSessions.userId, userId),
        audiobookId === null ? undefined : eq(listeningSessions.audiobookId, audiobookId),
      );
      const [rows, [counted]] = await Promise.all([
        db
          .select({ session: listeningSessions, name: audiobooks.title })
          .from(listeningSessions)
          .innerJoin(audiobooks, eq(audiobooks.id, listeningSessions.audiobookId))
          .where(wanted)
          .orderBy(
            desc(listeningSessions.updatedAt),
            asc(listeningSessions.id),
            asc(listeningSessions.audiobookId),
          )
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(listeningSessions).where(wanted),
      ]);
      return {
        sessions: rows.map(({ session, name }) => ({
          id: session.id,
          title: { type: 'audiobook', id: session.audiobookId, name },
          startPositionMs: session.startPositionMs,
          positionMs: session.positionMs,
          listenedMs: session.listenedMs,
          deviceName: session.deviceName,
          startedAt: session.startedAt.toISOString(),
          updatedAt: session.updatedAt.toISOString(),
        })),
        total: counted?.total ?? 0,
      };
    },

    async deleteSession(userId, id) {
      const rows = await db
        .delete(listeningSessions)
        .where(and(eq(listeningSessions.userId, userId), eq(listeningSessions.id, id)))
        .returning({ id: listeningSessions.id });
      return rows.length > 0;
    },
  };
}
