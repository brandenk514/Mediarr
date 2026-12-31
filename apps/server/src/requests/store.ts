import { randomUUID } from 'node:crypto';
import {
  and,
  count,
  desc,
  eq,
  exists,
  inArray,
  ne,
  not,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { onPage, schema, StoredDataError, type MediarrDb } from '@mediarr/db';
import { bookLacksFile } from '@mediarr/module-books';
import { movieHasFile } from '@mediarr/module-movies';
import { albumHasFile } from '@mediarr/module-music';
import { tvEpisodeHasFile } from '@mediarr/module-tv';
import {
  MEDIA_REQUEST_MODULE,
  type MediaRequestListQuery,
  type MediaRequestModule,
  type MediaRequestStatus,
} from '@mediarr/shared';
import { removeBook } from '../books-management/store.js';
import type { RemovalOutcome, Transaction } from '../management/remove.js';
import { removeMovie } from '../movie-management/store.js';
import { removeAlbum } from '../music-management/store.js';
import { removeSeries } from '../tv-series/store.js';

const {
  mediaRequests,
  users,
  movies,
  tvSeries,
  tvSeasons,
  tvEpisodes,
  musicArtists,
  musicAlbums,
  bookAuthors,
  bookBooks,
  downloadGrabs,
  qualityProfiles,
} = schema;
const deciders = alias(users, 'deciders');

interface RequestUser {
  id: string;
  username: string;
}

export interface MediaRequestRow {
  id: string;
  module: MediaRequestModule;
  providerId: string;
  title: string;
  year: number | null;
  posterUrl: string | null;
  /** The artist or author, by the provider's id; null for movies and series. */
  creator: { id: string; name: string } | null;
  /** The album or book in the library, once an approval added or found it. */
  libraryTitleId: string | null;
  status: MediaRequestStatus;
  requestedBy: RequestUser;
  requestedAt: Date;
  decidedBy: RequestUser | null;
  decidedAt: Date | null;
}

export type NewMediaRequest = Pick<
  MediaRequestRow,
  'module' | 'providerId' | 'title' | 'year' | 'posterUrl' | 'creator'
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

/** What an approval added; null for what the library had already. */
export interface Addition {
  addedTitleId: string | null;
  /** Its artist or author. */
  addedCreatorId: string | null;
  /** The album or book, added or not; null for movies and series, which have their number. */
  libraryTitleId: string | null;
}

export interface MediaRequestStore {
  get(id: string): Promise<MediaRequestRow | null>;
  /** The newest first, and how many there are on all pages. */
  list(filter: RequestFilter): Promise<{ rows: MediaRequestRow[]; total: number }>;
  /** `limit` is null for no limit. */
  create(request: NewMediaRequest, limit: RequestLimit | null): Promise<CreateOutcome>;
  /** Deletes a request that is still pending; false when there is none. */
  removePending(id: string): Promise<boolean>;
  /**
   * Stores and answers the ids that the title and its artist or author get
   * when a pending request is approved; null when there is no such request. If
   * an approval that was cut short added them already, those are their ids.
   */
  reserveIds(id: string): Promise<{ titleId: string; creatorId: string } | null>;
  /** Decides a request that is still pending; false when there is none. */
  decide(
    id: string,
    decision: {
      status: 'approved' | 'declined';
      decidedBy: string;
      decidedAt: Date;
      /** The title's current id, where the provider merged the one that was asked for. */
      providerId?: string;
    } & Addition,
  ): Promise<boolean>;
  /**
   * The quality profile of each request's artist or author, in their order, or
   * the module's default when they have none; null for movies and series.
   */
  profileNames(rows: MediaRequestRow[]): Promise<(string | null)[]>;
  /** Makes a decided request pending again, and removes the title that its approval added. */
  undo(id: string): Promise<UndoOutcome>;
}

/**
 * A stored request as the store reads it. The table's module column is the
 * root-folder enum, which #403 widened with 'audiobooks'; requests exist for
 * MEDIA_REQUEST_MODULE alone, and only what the API validated is ever
 * written — so a row reads back inside that enum, and `toStoredRequest`
 * says so instead of casting it.
 */
type StoredRequest = Omit<typeof mediaRequests.$inferSelect, 'module'> & {
  module: MediaRequestModule;
};

function toStoredRequest(row: typeof mediaRequests.$inferSelect): StoredRequest {
  const parsed = MEDIA_REQUEST_MODULE.safeParse(row.module);
  if (!parsed.success) {
    throw new StoredDataError(
      'invalid_request_module',
      `Stored request module is not a request module: ${row.module}`,
    );
  }
  return { ...row, module: parsed.data };
}

/** Where each module keeps its titles. */
export const LIBRARY = {
  movies: {
    table: movies,
    providerId: sql<string>`${movies.tmdbId}::text`,
    grabs: downloadGrabs.movieId,
    remove: removeMovie,
  },
  tv: {
    table: tvSeries,
    providerId: sql<string>`${tvSeries.tmdbId}::text`,
    grabs: downloadGrabs.seriesId,
    remove: removeSeries,
  },
  music: {
    table: musicAlbums,
    providerId: sql<string>`${musicAlbums.releaseGroupId}`,
    grabs: downloadGrabs.albumId,
    remove: removeAlbum,
  },
  books: {
    table: bookBooks,
    providerId: sql<string>`${bookBooks.workKey}`,
    grabs: downloadGrabs.bookId,
    remove: removeBook,
  },
};

/** Where music and books keep who made the titles. */
const CREATORS = {
  music: {
    table: musicArtists,
    providerId: musicArtists.artistMbid,
    titles: musicAlbums,
    of: musicAlbums.artistId,
  },
  books: {
    table: bookAuthors,
    providerId: bookAuthors.authorKey,
    titles: bookBooks,
    of: bookBooks.authorId,
  },
};

export const creatorsOf = (module: MediaRequestModule) =>
  module === 'music' || module === 'books' ? CREATORS[module] : null;

/** The id of the title in the library, if it is there. */
async function findTitle(
  tx: Transaction,
  { module, providerId }: StoredRequest,
): Promise<string | null> {
  const library = LIBRARY[module];
  const [title] = await tx
    .select({ id: library.table.id })
    .from(library.table)
    .where(eq(library.providerId, providerId));
  return title?.id ?? null;
}

/**
 * Removes the title that an approval added, unless something happened to it
 * since. Answers why it did not, and has changed nothing then.
 */
async function removeAdded(tx: Transaction, request: StoredRequest): Promise<UndoOutcome | null> {
  const id = request.addedTitleId;
  if (id === null) return 'title_not_added';
  const { table, providerId, grabs, remove } = LIBRARY[request.module];
  // The lock holds off a new grab until this is done.
  const [title] = await tx
    .select({ providerId })
    .from(table)
    .where(eq(table.id, id))
    .for('update');
  // An admin removed it already.
  if (title !== undefined) {
    if (title.providerId !== request.providerId) return 'title_not_added';
    const [grab] = await tx
      .select({ id: downloadGrabs.id })
      .from(downloadGrabs)
      .where(eq(grabs, id))
      .limit(1);
    if (grab !== undefined) return 'already_grabbed';
    const outcome = await remove(tx, id);
    if (outcome !== 'removed' && outcome !== 'not_found') return outcome;
  }
  await removeAddedCreator(tx, request);
  return null;
}

/**
 * Removes the artist or author that an approval added, once the library has
 * nothing else of theirs. Until then, Undo of the other requests does it.
 */
export async function removeAddedCreator(
  tx: Transaction,
  { module, addedCreatorId: id }: Pick<StoredRequest, 'module' | 'addedCreatorId'>,
): Promise<void> {
  const creators = creatorsOf(module);
  if (creators === null || id === null) return;
  // The lock holds off a new title until this is done.
  await tx
    .select({ id: creators.table.id })
    .from(creators.table)
    .where(eq(creators.table.id, id))
    .for('update');
  const titles = await tx
    .select({ id: creators.titles.id })
    .from(creators.titles)
    .where(eq(creators.of, id));
  if (titles.length === 0) {
    await tx.delete(creators.table).where(eq(creators.table.id, id));
    return;
  }
  await tx
    .update(mediaRequests)
    .set({ addedCreatorId: id })
    .where(
      and(
        eq(mediaRequests.status, 'approved'),
        inArray(
          mediaRequests.addedTitleId,
          titles.map((title) => title.id),
        ),
      ),
    );
}

export function createMediaRequestStore(db: MediarrDb): MediaRequestStore {
  const isPending = (id: string) =>
    and(eq(mediaRequests.id, id), eq(mediaRequests.status, 'pending'));

  /** The library's album or book is known by the provider's id, or by its own. */
  function ofWork(module: 'music' | 'books', where: SQL): SQL | undefined {
    const { table, providerId } = LIBRARY[module];
    return and(
      eq(mediaRequests.module, module),
      exists(
        db
          .select({ id: table.id })
          .from(table)
          .where(
            and(
              or(
                eq(providerId, mediaRequests.providerId),
                eq(table.id, mediaRequests.libraryTitleId),
              ),
              where,
            ),
          ),
      ),
    );
  }

  /**
   * The title is in the library, with something to watch or without: the same
   * line that `library-status.ts` and `work-status.ts` of Discover draw, where specials don't count.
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
      ofWork('music', withFile(albumHasFile(db))),
      ofWork('books', withFile(not(bookLacksFile(db)))),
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
    const { id, module, providerId, title, year, posterUrl, status } = toStoredRequest(request);
    const { creator, creatorId, libraryTitleId, requestedAt, decidedAt } = request;
    return {
      ...{ id, module, providerId, title, year, posterUrl, status },
      creator: creator === null || creatorId === null ? null : { id: creatorId, name: creator },
      ...{ libraryTitleId, requestedBy, requestedAt, decidedBy, decidedAt },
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

    create: ({ creator, ...request }, limit) =>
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
          .values({ ...request, creator: creator?.name, creatorId: creator?.id })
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

    reserveIds: (id) =>
      db.transaction(async (tx) => {
        const [stored] = await tx.select().from(mediaRequests).where(isPending(id)).for('update');
        if (stored === undefined) return null;
        const request = toStoredRequest(stored);
        const { addedTitleId, addedCreatorId } = request;
        const creators = creatorsOf(request.module);
        async function isOwnCreator(): Promise<boolean> {
          if (creators === null || addedCreatorId === null) return false;
          const [creator] = await tx
            .select({ providerId: creators.providerId })
            .from(creators.table)
            .where(eq(creators.table.id, addedCreatorId));
          return creator !== undefined && creator.providerId === request.creatorId;
        }
        const isOwnTitle = addedTitleId !== null && (await findTitle(tx, request)) === addedTitleId;
        // Never one that was used before: that title may be matched to another one now.
        const titleId = isOwnTitle ? addedTitleId : randomUUID();
        const creatorId = (await isOwnCreator()) ? addedCreatorId! : randomUUID();
        await tx
          .update(mediaRequests)
          .set({ addedTitleId: titleId, addedCreatorId: creators && creatorId })
          .where(eq(mediaRequests.id, id));
        return { titleId, creatorId };
      }),

    async profileNames(rows) {
      const ofWorks = rows.filter(({ module }) => creatorsOf(module) !== null);
      if (ofWorks.length === 0) return rows.map(() => null);
      const namesOf = (module: 'music' | 'books') => {
        const { table, providerId } = CREATORS[module];
        const ids = ofWorks.flatMap((row) => (row.module === module && row.creator?.id) || []);
        return db
          .select({ creatorId: providerId, name: qualityProfiles.name })
          .from(table)
          .innerJoin(qualityProfiles, eq(qualityProfiles.id, table.qualityProfileId))
          .where(inArray(providerId, ids));
      };
      const [music, books, defaults] = await Promise.all([
        namesOf('music'),
        namesOf('books'),
        db.select().from(qualityProfiles).where(eq(qualityProfiles.isDefault, true)),
      ]);
      return rows.map(({ module, creator }) => {
        if (creatorsOf(module) === null) return null;
        const own = (module === 'music' ? music : books).find((p) => p.creatorId === creator?.id);
        return (own ?? defaults.find((profile) => profile.module === module))?.name ?? null;
      });
    },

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
        const [stored] = await tx
          .select()
          .from(mediaRequests)
          .where(eq(mediaRequests.id, id))
          .for('update');
        if (stored === undefined || stored.status === 'pending') return 'not_decided';
        const request = toStoredRequest(stored);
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
          .set({
            ...{ status: 'pending', decidedBy: null, decidedAt: null },
            ...{ addedTitleId: null, addedCreatorId: null, libraryTitleId: null },
          })
          .where(eq(mediaRequests.id, id));
        return 'undone';
      }),
  };
}
