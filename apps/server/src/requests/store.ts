import { and, count, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { onPage, schema, type MediarrDb } from '@mediarr/db';
import type { MediaRequestModule, MediaRequestStatus } from '@mediarr/shared';
import type { RemovalOutcome, Transaction } from '../management/remove.js';
import { removeMovie } from '../movie-management/store.js';
import { removeSeries } from '../tv-series/store.js';

const { mediaRequests, users, movies, tvSeries, downloadGrabs } = schema;
const deciders = alias(users, 'deciders');

interface RequestUser {
  id: string;
  username: string;
}

export interface MediaRequestRow {
  id: string;
  module: MediaRequestModule;
  tmdbId: number;
  title: string;
  year: number | null;
  posterUrl: string | null;
  status: MediaRequestStatus;
  requestedBy: RequestUser;
  requestedAt: Date;
  decidedBy: RequestUser | null;
  decidedAt: Date | null;
}

export type NewMediaRequest = Pick<
  MediaRequestRow,
  'module' | 'tmdbId' | 'title' | 'year' | 'posterUrl'
> & { requestedBy: string };

export interface RequestFilter {
  modules: MediaRequestModule[];
  /** Only the requests of this user. */
  requestedBy?: string;
  status?: MediaRequestStatus;
  limit?: number;
  offset?: number;
}

export type CreateOutcome =
  | { status: 'created'; id: string }
  | { status: 'already_requested' }
  | { status: 'request_limit_reached' }
  /** The user was deleted in the meantime. */
  | { status: 'no_user' };

export type UndoOutcome =
  | 'undone'
  /** It is pending, or gone. */
  | 'not_decided'
  /** The same title was requested again since. */
  | 'already_requested'
  /** The library had the title before the approval, or it is matched to another one now. */
  | 'title_not_added'
  | 'already_grabbed'
  | Exclude<RemovalOutcome, 'removed' | 'not_found'>;

export interface MediaRequestStore {
  get(id: string): Promise<MediaRequestRow | null>;
  /** The newest first, and how many there are on all pages. */
  list(filter: RequestFilter): Promise<{ rows: MediaRequestRow[]; total: number }>;
  /** `limit` is how many of the user's requests can be pending; null for no limit. */
  create(request: NewMediaRequest, limit: number | null): Promise<CreateOutcome>;
  /** Deletes a request that is still pending; false when there is none. */
  removePending(id: string): Promise<boolean>;
  /** Decides a request that is still pending; false when there is none. */
  decide(
    id: string,
    decision: {
      status: 'approved' | 'declined';
      decidedBy: string;
      decidedAt: Date;
      /** The title in the library, if the approval is what added it. */
      addedTitleId: string | null;
    },
  ): Promise<boolean>;
  /** Makes a decided request pending again, and removes the title that its approval added. */
  undo(id: string): Promise<UndoOutcome>;
}

/**
 * Removes the title that an approval added, unless something happened to it
 * since. Answers why it did not, and has changed nothing then.
 */
async function removeAdded(
  tx: Transaction,
  request: typeof mediaRequests.$inferSelect,
): Promise<UndoOutcome | null> {
  const id = request.addedTitleId;
  if (id === null) return 'title_not_added';
  const isMovie = request.module === 'movies';
  const table = isMovie ? movies : tvSeries;
  // The lock holds off a new grab until this is done.
  const [title] = await tx
    .select({ tmdbId: table.tmdbId })
    .from(table)
    .where(eq(table.id, id))
    .for('update');
  // An admin removed it already.
  if (title === undefined) return null;
  if (String(title.tmdbId) !== request.providerId) return 'title_not_added';
  const [grab] = await tx
    .select({ id: downloadGrabs.id })
    .from(downloadGrabs)
    .where(eq(isMovie ? downloadGrabs.movieId : downloadGrabs.seriesId, id))
    .limit(1);
  if (grab !== undefined) return 'already_grabbed';
  const outcome = await (isMovie ? removeMovie : removeSeries)(tx, id);
  return outcome === 'removed' || outcome === 'not_found' ? null : outcome;
}

export function createMediaRequestStore(db: MediarrDb): MediaRequestStore {
  const isPending = (id: string) =>
    and(eq(mediaRequests.id, id), eq(mediaRequests.status, 'pending'));

  function select(where: SQL | undefined) {
    return db
      .select({
        request: mediaRequests,
        requestedBy: { id: users.id, username: users.username },
        decidedBy: { id: deciders.id, username: deciders.username },
      })
      .from(mediaRequests)
      .innerJoin(users, eq(users.id, mediaRequests.requestedBy))
      .leftJoin(deciders, eq(deciders.id, mediaRequests.decidedBy))
      .where(where)
      .orderBy(desc(mediaRequests.requestedAt), desc(mediaRequests.id))
      .$dynamic();
  }

  function toRow({
    request,
    requestedBy,
    decidedBy,
  }: Awaited<ReturnType<typeof select>>[number]): MediaRequestRow {
    const { id, title, year, posterUrl, status, requestedAt, decidedAt } = request;
    return {
      id,
      // Only these two are ever written, until #616.
      module: request.module as MediaRequestModule,
      tmdbId: Number(request.providerId),
      title,
      year,
      posterUrl,
      status,
      requestedBy,
      requestedAt,
      decidedBy,
      decidedAt,
    };
  }

  return {
    async get(id) {
      const [row] = await select(eq(mediaRequests.id, id));
      return row === undefined ? null : toRow(row);
    },

    async list({ modules, requestedBy, status, ...page }) {
      const where = and(
        inArray(mediaRequests.module, modules),
        requestedBy === undefined ? undefined : eq(mediaRequests.requestedBy, requestedBy),
        status === undefined ? undefined : eq(mediaRequests.status, status),
      );
      const [rows, [all]] = await Promise.all([
        onPage(select(where), page),
        db.select({ total: count() }).from(mediaRequests).where(where),
      ]);
      return { rows: rows.map(toRow), total: all?.total ?? 0 };
    },

    create: ({ tmdbId, ...request }, limit) =>
      db.transaction(async (tx) => {
        // One at a time per user, so that two requests cannot both take the last place.
        const [user] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, request.requestedBy))
          .for('no key update');
        if (user === undefined) return { status: 'no_user' };
        if (limit !== null) {
          const [pending] = await tx
            .select({ total: count() })
            .from(mediaRequests)
            .where(
              and(
                eq(mediaRequests.requestedBy, request.requestedBy),
                eq(mediaRequests.status, 'pending'),
              ),
            );
          if ((pending?.total ?? 0) >= limit) return { status: 'request_limit_reached' };
        }
        const [created] = await tx
          .insert(mediaRequests)
          .values({ ...request, providerId: String(tmdbId) })
          // The only thing to conflict with: the title is pending already.
          .onConflictDoNothing()
          .returning({ id: mediaRequests.id });
        return created === undefined
          ? { status: 'already_requested' }
          : { status: 'created', id: created.id };
      }),

    async removePending(id) {
      const removed = await db
        .delete(mediaRequests)
        .where(isPending(id))
        .returning({ id: mediaRequests.id });
      return removed.length > 0;
    },

    async decide(id, decision) {
      const decided = await db
        .update(mediaRequests)
        .set(decision)
        .where(isPending(id))
        .returning({ id: mediaRequests.id });
      return decided.length > 0;
    },

    undo: (id) =>
      db.transaction(async (tx) => {
        const [request] = await tx
          .select()
          .from(mediaRequests)
          .where(eq(mediaRequests.id, id))
          .for('update');
        if (request === undefined || request.status === 'pending') return 'not_decided';
        const [again] = await tx
          .select({ id: mediaRequests.id })
          .from(mediaRequests)
          .where(
            and(
              eq(mediaRequests.module, request.module),
              eq(mediaRequests.providerId, request.providerId),
              eq(mediaRequests.status, 'pending'),
            ),
          );
        if (again !== undefined) return 'already_requested';
        const refusal = request.status === 'approved' ? await removeAdded(tx, request) : null;
        if (refusal !== null) return refusal;
        await tx
          .update(mediaRequests)
          .set({ status: 'pending', decidedBy: null, decidedAt: null, addedTitleId: null })
          .where(eq(mediaRequests.id, id));
        return 'undone';
      }),
  };
}
