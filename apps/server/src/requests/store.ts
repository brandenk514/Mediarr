import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, exists, inArray, ne, not, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { onPage, schema, type MediarrDb } from '@mediarr/db';
import { movieHasFile } from '@mediarr/module-movies';
import { tvEpisodeHasFile } from '@mediarr/module-tv';
import type {
  MediaRequestListQuery,
  MediaRequestModule,
  MediaRequestStatus,
} from '@mediarr/shared';
import type { RemovalOutcome, Transaction } from '../management/remove.js';
import { removeMovie } from '../movie-management/store.js';
import { removeSeries } from '../tv-series/store.js';

const { mediaRequests, users, movies, tvSeries, tvSeasons, tvEpisodes, downloadGrabs } = schema;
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
  library?: MediaRequestListQuery['library'];
  limit?: number;
  offset?: number;
}

export interface RequestLimit {
  /** How many of the user's requests can be pending. */
  pending: number;
  /** The modules that count: the user cannot see, or take back, what is in the others. */
  modules: MediaRequestModule[];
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
  /** The library got the title in another way since. */
  | 'already_in_library'
  /** The library had the title before the approval, or it is matched to another one now. */
  | 'title_not_added'
  | 'already_grabbed'
  | Exclude<RemovalOutcome, 'removed' | 'not_found'>;

export interface MediaRequestStore {
  get(id: string): Promise<MediaRequestRow | null>;
  /** The newest first, and how many there are on all pages. */
  list(filter: RequestFilter): Promise<{ rows: MediaRequestRow[]; total: number }>;
  /** `limit` is null for no limit. */
  create(request: NewMediaRequest, limit: RequestLimit | null): Promise<CreateOutcome>;
  /** Deletes a request that is still pending; false when there is none. */
  removePending(id: string): Promise<boolean>;
  /**
   * Stores and answers the id that the title gets when a pending request is
   * approved; null when there is no such request. If an approval that was cut
   * short added the title already, that is the title's id.
   */
  reserveTitleId(id: string): Promise<string | null>;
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

/** The id of the title in the library, if it is there. */
async function findTitle(
  tx: Transaction,
  { module, providerId }: typeof mediaRequests.$inferSelect,
): Promise<string | null> {
  const table = module === 'movies' ? movies : tvSeries;
  const [title] = await tx
    .select({ id: table.id })
    .from(table)
    .where(eq(table.tmdbId, Number(providerId)));
  return title?.id ?? null;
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

  /**
   * The title is in the library, with something to watch or without: the same
   * line that `library-status.ts` of Discover draws, where specials don't count.
   */
  function inLibrary(library: 'on_the_way' | 'ready'): SQL | undefined {
    const withFile = (hasFile: SQL) => (library === 'ready' ? hasFile : not(hasFile));
    const seriesHasFile = exists(
      db
        .select({ id: tvEpisodes.id })
        .from(tvEpisodes)
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .where(
          and(
            eq(tvSeasons.seriesId, tvSeries.id),
            ne(tvSeasons.seasonNumber, 0),
            tvEpisodeHasFile(),
          ),
        ),
    );
    return or(
      and(
        eq(mediaRequests.module, 'movies'),
        inArray(
          mediaRequests.providerId,
          db
            .select({ id: sql<string>`${movies.tmdbId}::text` })
            .from(movies)
            .where(withFile(movieHasFile())),
        ),
      ),
      and(
        eq(mediaRequests.module, 'tv'),
        inArray(
          mediaRequests.providerId,
          db
            .select({ id: sql<string>`${tvSeries.tmdbId}::text` })
            .from(tvSeries)
            .where(withFile(seriesHasFile)),
        ),
      ),
    );
  }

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

    async list({ modules, requestedBy, status, library, ...page }) {
      const where = and(
        inArray(mediaRequests.module, modules),
        requestedBy === undefined ? undefined : eq(mediaRequests.requestedBy, requestedBy),
        status === undefined ? undefined : eq(mediaRequests.status, status),
        library === undefined ? undefined : inLibrary(library),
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
                inArray(mediaRequests.module, limit.modules),
              ),
            );
          if ((pending?.total ?? 0) >= limit.pending) return { status: 'request_limit_reached' };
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

    reserveTitleId: (id) =>
      db.transaction(async (tx) => {
        const [request] = await tx.select().from(mediaRequests).where(isPending(id)).for('update');
        if (request === undefined) return null;
        const { addedTitleId } = request;
        if (addedTitleId !== null && (await findTitle(tx, request)) === addedTitleId) {
          return addedTitleId;
        }
        // Never one that was used before: that title may be matched to another one now.
        const newId = randomUUID();
        await tx.update(mediaRequests).set({ addedTitleId: newId }).where(eq(mediaRequests.id, id));
        return newId;
      }),

    async decide(id, { decidedBy, ...decision }) {
      const decided = await db
        .update(mediaRequests)
        .set({
          ...decision,
          // Null when that admin was deleted while the title was added.
          decidedBy: sql`(select ${users.id} from ${users} where ${users.id} = ${decidedBy})`,
        })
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
        // Added for another request, by hand or by a scan. What is in the
        // library cannot be requested.
        if ((await findTitle(tx, request)) !== null) return 'already_in_library';
        await tx
          .update(mediaRequests)
          .set({ status: 'pending', decidedBy: null, decidedAt: null, addedTitleId: null })
          .where(eq(mediaRequests.id, id));
        return 'undone';
      }),
  };
}
