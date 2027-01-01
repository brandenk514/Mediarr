import { and, asc, count, desc, eq, exists, gt, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  BOOK_SEND_FAILURE,
  EREADER_LIMIT_PER_USER,
  EREADER_SEND_LIMIT,
  type BookSendDto,
  type BookSendFailure,
  type EreaderDto,
  type EreaderRequest,
  type SharedEreaderDto,
  type SharedEreaderRequest,
} from '@mediarr/shared';
import { extensionOf } from '../download-import/layout.js';

const {
  bookAuthors,
  bookBooks,
  bookEditions,
  ereaders,
  ereaderSends,
  ereaderUsers,
  libraryFiles,
  rootFolders,
  users,
} = schema;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const KEEP_MS = 30 * DAY_MS;
/** Most sends are over long before; for the others it is worth asking the queue. */
const OVERDUE_MS = HOUR_MS;
const SHOWN_SENDS = 5;
/** The reason of a send that is still going on, once the mail server may have all of it. */
const HANDED_OVER: BookSendFailure = 'unconfirmed';

export interface SendableEdition {
  id: string;
  format: string;
  size: number;
}

/** A send with what it takes, as it is now. */
export interface PendingSend {
  /** Null when it is gone, or no longer for this user. */
  ereaderAddress: string | null;
  /** Null when the edition has no file any more. */
  file: { storedPath: string; format: string; title: string; author: string } | null;
  /** The mail server may have it already, so it must not be sent again. */
  isHandedOver: boolean;
}

export interface EreaderStore {
  own(userId: string): Promise<EreaderDto[]>;
  /** Null when the user has as many as they may have. */
  addOwn(userId: string, ereader: EreaderRequest): Promise<EreaderDto | null>;
  /** Null when the user has no such e-reader. */
  editOwn(userId: string, id: string, ereader: EreaderRequest): Promise<EreaderDto | null>;
  removeOwn(userId: string, id: string): Promise<boolean>;

  shared(): Promise<SharedEreaderDto[]>;
  addShared(ereader: SharedEreaderRequest): Promise<SharedEreaderDto>;
  editShared(id: string, ereader: SharedEreaderRequest): Promise<SharedEreaderDto | null>;
  removeShared(id: string): Promise<boolean>;

  /** Every e-reader that this user may send to, their own first. */
  usable(userId: string): Promise<(EreaderDto & { shared: boolean })[]>;
  /** Null when there is no such book. Editions without a file are left out. */
  editions(bookId: string): Promise<SendableEdition[] | null>;
  edition(id: string): Promise<(SendableEdition & { bookId: string }) | null>;

  /** The newest few. `isQueued` tells whether the job of a send is still there. */
  sends(
    userId: string,
    bookId: string,
    isQueued: (sendId: string) => Promise<boolean>,
  ): Promise<BookSendDto[]>;
  /** Null when the user sent too many lately. */
  addSend(send: {
    userId: string;
    ereader: { id: string; name: string };
    edition: { id: string; bookId: string; format: string };
  }): Promise<{ id: string } | null>;
  /** Null once it is over. */
  pending(sendId: string): Promise<PendingSend | null>;
  /** Before the mail server gets the end of it. */
  handOver(sendId: string): Promise<void>;
  /** After all, the mail server did not take it. */
  takeBack(sendId: string): Promise<void>;
  finish(sendId: string, failure: BookSendFailure | null): Promise<void>;
}

const asDto = ({ id, name, address }: EreaderDto): EreaderDto => ({ id, name, address });

export function createEreaderStore(db: MediarrDb): EreaderStore {
  type Queries = Pick<MediarrDb, 'select' | 'insert' | 'delete'>;

  const isOwn = (userId: string, id: string) =>
    and(eq(ereaders.id, id), eq(ereaders.userId, userId));
  const isShared = (id: string) => and(eq(ereaders.id, id), isNull(ereaders.userId));

  const mayUse = (userId: string | typeof ereaderSends.userId): SQL =>
    or(
      eq(ereaders.userId, userId),
      and(
        isNull(ereaders.userId),
        or(
          ereaders.everyone,
          exists(
            db
              .select({ one: sql`1` })
              .from(ereaderUsers)
              .where(and(eq(ereaderUsers.ereaderId, ereaders.id), eq(ereaderUsers.userId, userId))),
          ),
        ),
      ),
    )!;

  /** Replaces who may use it, and leaves out users that were deleted meanwhile. */
  async function setUsers(
    tx: Queries,
    ereaderId: string,
    { everyone, userIds }: SharedEreaderRequest,
  ): Promise<string[]> {
    await tx.delete(ereaderUsers).where(eq(ereaderUsers.ereaderId, ereaderId));
    if (everyone || userIds.length === 0) return [];
    const known = await tx
      .select({ id: users.id })
      .from(users)
      .where(sql`${users.id} = any(${sql.param(userIds)}::uuid[])`)
      .orderBy(asc(users.id))
      .for('key share');
    if (known.length === 0) return [];
    await tx.insert(ereaderUsers).values(known.map(({ id }) => ({ ereaderId, userId: id })));
    return known.map(({ id }) => id);
  }

  const editionFiles = (where: SQL) =>
    db
      .select({
        id: bookEditions.id,
        bookId: bookEditions.bookId,
        path: libraryFiles.path,
        size: libraryFiles.size,
      })
      .from(bookEditions)
      .innerJoin(libraryFiles, eq(libraryFiles.id, bookEditions.libraryFileId))
      .where(and(isNull(libraryFiles.goneAt), where))
      .orderBy(bookEditions.id);

  return {
    async own(userId) {
      const rows = await db
        .select()
        .from(ereaders)
        .where(eq(ereaders.userId, userId))
        .orderBy(asc(ereaders.createdAt), asc(ereaders.id));
      return rows.map(asDto);
    },

    async addOwn(userId, { name, address }) {
      return db.transaction(async (tx) => {
        // One at a time per user, or two at once would both find room.
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
        const [own] = await tx
          .select({ count: count() })
          .from(ereaders)
          .where(eq(ereaders.userId, userId));
        if (own!.count >= EREADER_LIMIT_PER_USER) return null;
        const [row] = await tx.insert(ereaders).values({ userId, name, address }).returning();
        return asDto(row!);
      });
    },

    async editOwn(userId, id, { name, address }) {
      const [row] = await db
        .update(ereaders)
        .set({ name, address })
        .where(isOwn(userId, id))
        .returning();
      return row === undefined ? null : asDto(row);
    },

    async removeOwn(userId, id) {
      const gone = await db.delete(ereaders).where(isOwn(userId, id)).returning({ id: ereaders.id });
      return gone.length > 0;
    },

    async shared() {
      const [rows, links] = await Promise.all([
        db
          .select()
          .from(ereaders)
          .where(isNull(ereaders.userId))
          .orderBy(asc(ereaders.createdAt), asc(ereaders.id)),
        db.select().from(ereaderUsers).orderBy(asc(ereaderUsers.userId)),
      ]);
      return rows.map((row) => ({
        ...asDto(row),
        everyone: row.everyone,
        userIds: links.filter(({ ereaderId }) => ereaderId === row.id).map(({ userId }) => userId),
      }));
    },

    async addShared(request) {
      const { name, address, everyone } = request;
      return db.transaction(async (tx) => {
        const [row] = await tx.insert(ereaders).values({ name, address, everyone }).returning();
        return { ...asDto(row!), everyone, userIds: await setUsers(tx, row!.id, request) };
      });
    },

    async editShared(id, request) {
      const { name, address, everyone } = request;
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(ereaders)
          .set({ name, address, everyone })
          .where(isShared(id))
          .returning();
        if (row === undefined) return null;
        return { ...asDto(row), everyone, userIds: await setUsers(tx, id, request) };
      });
    },

    async removeShared(id) {
      const gone = await db.delete(ereaders).where(isShared(id)).returning({ id: ereaders.id });
      return gone.length > 0;
    },

    async usable(userId) {
      const rows = await db
        .select()
        .from(ereaders)
        .where(mayUse(userId))
        .orderBy(sql`${ereaders.userId} is null`, asc(ereaders.createdAt), asc(ereaders.id));
      return rows.map((row) => ({ ...asDto(row), shared: row.userId === null }));
    },

    async editions(bookId) {
      const [book] = await db
        .select({ id: bookBooks.id })
        .from(bookBooks)
        .where(eq(bookBooks.id, bookId));
      if (book === undefined) return null;
      const rows = await editionFiles(eq(bookEditions.bookId, bookId));
      const order = ['epub', 'pdf'];
      const rank = (format: string) => (order.indexOf(format) + order.length + 1) % (order.length + 1);
      return rows
        .map(({ id, path, size }) => ({ id, size, format: extensionOf(path) }))
        .sort((a, b) => rank(a.format) - rank(b.format));
    },

    async edition(id) {
      const [row] = await editionFiles(eq(bookEditions.id, id));
      return row === undefined
        ? null
        : { id, bookId: row.bookId, size: row.size, format: extensionOf(row.path) };
    },

    async sends(userId, bookId, isQueued) {
      const rows = await db
        .select()
        .from(ereaderSends)
        .where(and(eq(ereaderSends.userId, userId), eq(ereaderSends.bookId, bookId)))
        .orderBy(desc(ereaderSends.createdAt), desc(ereaderSends.id))
        .limit(SHOWN_SENDS);
      return Promise.all(
        rows.map(async ({ id, ereaderName, format, status, reason, createdAt }) => {
          // It may wait behind many others, so its age alone says nothing.
          const isLost =
            status === 'sending' &&
            createdAt.getTime() < Date.now() - OVERDUE_MS &&
            !(await isQueued(id));
          const isFailed = isLost || status === 'failed';
          return {
            ...{ id, ereaderName, format },
            status: isFailed ? ('failed' as const) : status,
            reason: isFailed
              ? (BOOK_SEND_FAILURE.safeParse(reason).data ?? (isLost ? 'interrupted' : 'failed'))
              : null,
            createdAt: createdAt.toISOString(),
          };
        }),
      );
    },

    async addSend({ userId, ereader, edition }) {
      return db.transaction(async (tx) => {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
        const before = (ms: number) => new Date(Date.now() - ms);
        const ofUser = eq(ereaderSends.userId, userId);
        await tx
          .delete(ereaderSends)
          .where(and(ofUser, lt(ereaderSends.createdAt, before(KEEP_MS))));
        const [lately] = await tx
          .select({
            day: count(),
            hour: sql<number>`count(*) filter (where ${gt(ereaderSends.createdAt, before(HOUR_MS))})`.mapWith(
              Number,
            ),
          })
          .from(ereaderSends)
          .where(and(ofUser, gt(ereaderSends.createdAt, before(DAY_MS))));
        const { perHour, perDay } = EREADER_SEND_LIMIT;
        if (lately!.hour >= perHour || lately!.day >= perDay) return null;
        const [row] = await tx
          .insert(ereaderSends)
          .values({
            userId,
            ereaderId: ereader.id,
            ereaderName: ereader.name,
            bookId: edition.bookId,
            editionId: edition.id,
            format: edition.format,
          })
          .returning({ id: ereaderSends.id });
        return row!;
      });
    },

    async pending(sendId) {
      const [row] = await db
        .select({
          address: ereaders.address,
          rootPath: rootFolders.path,
          path: libraryFiles.path,
          title: bookBooks.title,
          author: bookAuthors.name,
          reason: ereaderSends.reason,
        })
        .from(ereaderSends)
        .leftJoin(
          ereaders,
          and(eq(ereaders.id, ereaderSends.ereaderId), mayUse(ereaderSends.userId)),
        )
        .leftJoin(bookEditions, eq(bookEditions.id, ereaderSends.editionId))
        .leftJoin(bookBooks, eq(bookBooks.id, bookEditions.bookId))
        .leftJoin(bookAuthors, eq(bookAuthors.id, bookBooks.authorId))
        .leftJoin(
          libraryFiles,
          and(eq(libraryFiles.id, bookEditions.libraryFileId), isNull(libraryFiles.goneAt)),
        )
        .leftJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
        .where(and(eq(ereaderSends.id, sendId), eq(ereaderSends.status, 'sending')));
      if (row === undefined) return null;
      const { address, rootPath, path, title, author, reason } = row;
      return {
        ereaderAddress: address,
        file:
          rootPath === null || path === null || title === null || author === null
            ? null
            : { storedPath: `${rootPath}/${path}`, format: extensionOf(path), title, author },
        isHandedOver: reason === HANDED_OVER,
      };
    },

    async handOver(sendId) {
      await db
        .update(ereaderSends)
        .set({ reason: HANDED_OVER })
        .where(and(eq(ereaderSends.id, sendId), eq(ereaderSends.status, 'sending')));
    },

    async takeBack(sendId) {
      await db
        .update(ereaderSends)
        .set({ reason: null })
        .where(and(eq(ereaderSends.id, sendId), eq(ereaderSends.status, 'sending')));
    },

    async finish(sendId, failure) {
      await db
        .update(ereaderSends)
        .set({ status: failure === null ? 'sent' : 'failed', reason: failure })
        .where(eq(ereaderSends.id, sendId));
    },
  };
}
