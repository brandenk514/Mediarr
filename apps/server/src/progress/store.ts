import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { audiobookHasFile, isListeningTo } from '@mediarr/module-audiobooks';
import { editionHasFile } from '@mediarr/module-books';
import { movieHasFile } from '@mediarr/module-movies';
import { albumHasFile } from '@mediarr/module-music';
import { libraryFilePlays, tvEpisodeHasFile } from '@mediarr/module-tv';
import type { ProgressEpisodeDto, ProgressFlagType, ProgressTitleType } from '@mediarr/shared';
import { bookCanBeRead } from '../reading/store.js';
import {
  continueSession,
  isInTheMiddle,
  isPlayedAt,
  markPlayed,
  moveTo,
  NEVER_PLAYED,
  PLAYED_FROM,
  resetState,
  type PlayedRule,
  type Position,
  type ProgressState,
  type SessionReport,
} from './rules.js';

/**
 * What each user watched and read (#607). Every method takes the user it is
 * for, and touches the rows of that user only.
 */

const { titleProgress, titleNotInterested, users, libraryFileDetails } = schema;
const { tvSeries, tvSeasons, tvEpisodes, movies, musicAlbums, bookBooks, bookEditions } = schema;
const { audiobooks, listeningSessions } = schema;

/** The column of `title_progress` that each type of title is in. */
const PROGRESS_COLUMN = {
  episode: 'episodeId',
  movie: 'movieId',
  album: 'albumId',
  book: 'bookId',
  audiobook: 'audiobookId',
} as const;

/** The same for `title_not_interested`. */
const FLAG_COLUMN = {
  series: 'seriesId',
  movie: 'movieId',
  album: 'albumId',
  book: 'bookId',
  audiobook: 'audiobookId',
} as const;

const TABLES = {
  series: tvSeries,
  episode: tvEpisodes,
  movie: movies,
  album: musicAlbums,
  book: bookBooks,
  audiobook: audiobooks,
};

export interface ProgressTitle {
  type: ProgressTitleType;
  id: string;
}

export interface FlagTitle {
  type: ProgressFlagType;
  id: string;
}

export type PlayedTarget = ProgressTitle | { type: 'series'; id: string; seasonNumber?: number };

/** What an action changed, and all it takes to put it back. */
export type ProgressChange =
  | {
      kind: 'played';
      type: ProgressTitleType;
      /** Carried by each row since; one that has another time changed again. */
      at: Date;
      rows: { id: string; before: ProgressState | null }[];
    }
  | {
      kind: 'not-interested';
      title: FlagTitle;
      at: Date;
      before: Date | null;
      after: Date | null;
    };

/** Runs in the transaction of the change: when it fails, nothing has changed. */
export type RememberChange = (change: ProgressChange) => Promise<void>;

export interface ContinueEntry {
  title: { type: 'series' | 'movie' | 'book' | 'audiobook'; id: string };
  episode: ProgressEpisodeDto | null;
  /** Null for the next episode of a series, when it was never played. */
  state: ProgressState | null;
  /** A player of Mediarr can open its file. */
  canPlay: boolean;
  /** When the user last played it, any episode of a series, or the next episode was added. */
  at: Date;
}

export interface TitleProgress {
  state: ProgressState | null;
  notInterested: boolean;
  hasFile: boolean;
}

/** A series as a whole (#614). */
export interface SeriesOverview {
  /** Every episode with a file is played. Specials count only when there is nothing else. */
  played: boolean;
  hasFile: boolean;
  current: ContinueEntry | null;
  /**
   * `current`, or else the first episode that can play, unplayed ones first.
   * Null when `current` cannot play: Play must not start another one instead.
   */
  play: ProgressEpisodeDto | null;
}

export interface LookedUp {
  state: ProgressState | null;
  canPlay: boolean;
}

export interface SeriesProgress extends Omit<SeriesOverview, 'current'> {
  notInterested: boolean;
  current: ProgressEpisodeDto | null;
  episodes: { episodeId: string; state: ProgressState }[];
}

export interface ProgressStore {
  /** Null when there is no such title. */
  report(
    userId: string,
    title: ProgressTitle,
    position: Position,
    recordedAt: Date,
    more?: {
      /** From where on the title counts as played, if that is not the usual. */
      rule?: PlayedRule;
      /** Only for an audiobook. Kept also when a newer position is there already. */
      session?: SessionReport;
    },
  ): Promise<{ applied: boolean; state: ProgressState | null } | null>;
  /** `recordedAt` is null for something done right now, which always counts. */
  setPlayed(
    userId: string,
    target: PlayedTarget,
    played: boolean,
    recordedAt: Date | null,
    remember: RememberChange,
  ): Promise<'done' | 'not_found' | 'no_file'>;
  /** As if the title had never been started; `recordedAt` as in `setPlayed`. */
  reset(
    userId: string,
    title: ProgressTitle,
    recordedAt: Date | null,
    remember: RememberChange,
  ): Promise<'done' | 'not_found' | 'no_file'>;
  setNotInterested(
    userId: string,
    title: FlagTitle,
    notInterested: boolean,
    remember: RememberChange,
  ): Promise<'done' | 'not_found'>;
  /** Leaves alone what the user has changed or played since. */
  undo(userId: string, change: ProgressChange): Promise<void>;
  /** Null when there is no such title. */
  title(userId: string, title: ProgressTitle): Promise<TitleProgress | null>;
  series(userId: string, seriesId: string): Promise<SeriesProgress | null>;
  /** By id. A title that does not exist has no state and cannot play. */
  lookUp(
    userId: string,
    type: ProgressTitleType,
    ids: readonly string[],
  ): Promise<Map<string, LookedUp>>;
  /** By id, without the series that have no file. */
  overviews(userId: string, seriesIds: readonly string[]): Promise<Map<string, SeriesOverview>>;
  /**
   * The latest first; a title that has no file is left out. From
   * `audiobooksPlayedFrom` percent on, an audiobook is played, and left out too.
   */
  toContinue(
    userId: string,
    types: ReadonlySet<ContinueEntry['title']['type']>,
    audiobooksPlayedFrom: number | null,
  ): Promise<ContinueEntry[]>;
  /** The ids of the titles the user is not interested in. */
  notInterested(userId: string): Promise<Set<string>>;
}

type Tx = Parameters<Parameters<MediarrDb['transaction']>[0]>[0];
type Reader = MediarrDb | Tx;

const STATE = {
  positionMs: titleProgress.positionMs,
  durationMs: titleProgress.durationMs,
  place: titleProgress.place,
  fraction: titleProgress.fraction,
  playedAt: titleProgress.playedAt,
  recordedAt: titleProgress.recordedAt,
};

/** The columns of a `ProgressEpisodeDto`. */
export const EPISODE = {
  id: tvEpisodes.id,
  seasonNumber: tvSeasons.seasonNumber,
  episodeNumber: tvEpisodes.episodeNumber,
  title: tvEpisodes.title,
  stillUrl: tvEpisodes.stillUrl,
};

/** Rows per statement: Postgres takes 65,535 parameters. */
const CHUNK = 1000;

function chunks<T>(items: readonly T[]): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) result.push(items.slice(i, i + CHUNK));
  return result;
}

/** SQL of `compareEpisodeNumbers` in the TV module: "5-6" sorts as 5, the rest last. */
export const EPISODE_ORDER = sql`coalesce(substring(${tvEpisodes.episodeNumber} from '^[0-9]{1,9}')::int, 2147483647)`;
export const EPISODE_TEXT = sql`${tvEpisodes.episodeNumber} collate "C"`;

/** Whether a player of Mediarr can open the file, as `playback/store.ts` does. */
export function canPlayFile({ libraryFileId }: typeof tvEpisodes | typeof movies): SQL<boolean> {
  return libraryFilePlays(libraryFileId);
}

function bookHasFile(db: Reader): SQL {
  return exists(
    db
      .select({ id: bookEditions.id })
      .from(bookEditions)
      .where(and(eq(bookEditions.bookId, bookBooks.id), editionHasFile())),
  );
}

/* eslint-disable security/detect-object-injection -- every index below is one of our own type names */

export function createProgressStore(db: MediarrDb): ProgressStore {
  /**
   * One change at a time per user: each reads a state and writes the next one.
   * Null when the user was deleted a moment ago.
   */
  async function asUser<T>(userId: string, work: (tx: Tx) => Promise<T>): Promise<T | null> {
    return db.transaction(async (tx) => {
      const [user] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userId))
        .for('no key update');
      return user === undefined ? null : work(tx);
    });
  }

  /** What a change needs to know about its title; null when it is not in the library. */
  async function find(
    reader: Reader,
    { type, id }: ProgressTitle | FlagTitle,
  ): Promise<{ hasFile: boolean; seriesId: string | null } | null> {
    if (type === 'series') {
      const [row] = await reader.select({ id: tvSeries.id }).from(tvSeries).where(eq(tvSeries.id, id));
      return row === undefined ? null : { hasFile: false, seriesId: id };
    }
    if (type === 'episode') {
      const [row] = await reader
        .select({ hasFile: sql<boolean>`${tvEpisodeHasFile()}`, seriesId: tvSeasons.seriesId })
        .from(tvEpisodes)
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .where(eq(tvEpisodes.id, id));
      return row ?? null;
    }
    const [table, hasFile] = {
      movie: [movies, movieHasFile()] as const,
      album: [musicAlbums, albumHasFile(db)] as const,
      book: [bookBooks, bookHasFile(db)] as const,
      audiobook: [audiobooks, audiobookHasFile()] as const,
    }[type];
    const [row] = await reader
      .select({ hasFile: sql<boolean>`${hasFile}` })
      .from(table)
      .where(eq(table.id, id));
    return row === undefined ? null : { ...row, seriesId: null };
  }

  /**
   * Those of the titles that exist. Until the change is done, they cannot be
   * removed. They are locked in id order, as the metadata refresh and the
   * removal of a series do, so that these can wait for each other but never
   * deadlock. For the same reason, take all episodes of a change in one call.
   */
  async function hold(
    tx: Tx,
    type: ProgressTitleType | ProgressFlagType,
    ids: readonly string[],
  ): Promise<Set<string>> {
    const table = TABLES[type];
    const held = new Set<string>();
    for (const chunk of chunks([...ids].sort())) {
      const rows = await tx
        .select({ id: table.id })
        .from(table)
        .where(inArray(table.id, chunk))
        .orderBy(asc(table.id))
        .for('key share');
      for (const row of rows) held.add(row.id);
    }
    return held;
  }

  /** What a change needs to know about its title, which cannot be removed until it is done. */
  async function findAndHold(tx: Tx, title: ProgressTitle | FlagTitle) {
    const held = await hold(tx, title.type, [title.id]);
    return held.has(title.id) ? find(tx, title) : null;
  }

  async function states(
    reader: Reader,
    userId: string,
    type: ProgressTitleType,
    ids: readonly string[],
  ): Promise<Map<string, ProgressState>> {
    const column = titleProgress[PROGRESS_COLUMN[type]];
    const found = new Map<string, ProgressState>();
    for (const chunk of chunks(ids)) {
      const rows = await reader
        .select({ id: sql<string>`${column}`, state: STATE })
        .from(titleProgress)
        .where(and(eq(titleProgress.userId, userId), inArray(column, chunk)));
      for (const row of rows) found.set(row.id, row.state);
    }
    return found;
  }

  async function write(
    tx: Tx,
    userId: string,
    type: ProgressTitleType,
    rows: readonly { id: string; state: ProgressState }[],
  ): Promise<void> {
    const column = PROGRESS_COLUMN[type];
    for (const chunk of chunks(rows)) {
      await tx
        .insert(titleProgress)
        .values(chunk.map(({ id, state }) => ({ userId, [column]: id, ...state })))
        .onConflictDoUpdate({
          target: [titleProgress[column], titleProgress.userId],
          set: {
            positionMs: sql`excluded.position_ms`,
            durationMs: sql`excluded.duration_ms`,
            place: sql`excluded.place`,
            fraction: sql`excluded.fraction`,
            playedAt: sql`excluded.played_at`,
            recordedAt: sql`excluded.recorded_at`,
          },
        });
    }
  }

  const isFlag = (userId: string, { type, id }: FlagTitle) =>
    and(eq(titleNotInterested.userId, userId), eq(titleNotInterested[FLAG_COLUMN[type]], id));

  async function flaggedAt(reader: Reader, userId: string, title: FlagTitle): Promise<Date | null> {
    const [row] = await reader
      .select({ markedAt: titleNotInterested.markedAt })
      .from(titleNotInterested)
      .where(isFlag(userId, title));
    return row?.markedAt ?? null;
  }

  async function writeFlag(
    tx: Tx,
    userId: string,
    title: FlagTitle,
    markedAt: Date | null,
  ): Promise<void> {
    await tx.delete(titleNotInterested).where(isFlag(userId, title));
    if (markedAt === null) return;
    await tx
      .insert(titleNotInterested)
      .values({ userId, [FLAG_COLUMN[title.type]]: title.id, markedAt });
  }

  /** Whether the user has played or marked the title since, or any episode of a series. */
  async function changedSince(
    tx: Tx,
    userId: string,
    { type, id }: FlagTitle,
    at: Date,
  ): Promise<boolean> {
    const ofTitle =
      type === 'series'
        ? inArray(
            titleProgress.episodeId,
            tx
              .select({ id: tvEpisodes.id })
              .from(tvEpisodes)
              .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
              .where(eq(tvSeasons.seriesId, id)),
          )
        : eq(titleProgress[PROGRESS_COLUMN[type]], id);
    const [row] = await tx
      .select({ id: titleProgress.id })
      .from(titleProgress)
      .where(and(eq(titleProgress.userId, userId), gt(titleProgress.recordedAt, at), ofTitle))
      .limit(1);
    return row !== undefined;
  }

  function flagOf(title: ProgressTitle, seriesId: string | null): FlagTitle {
    if (title.type !== 'episode') return { type: title.type, id: title.id };
    return { type: 'series', id: seriesId! };
  }

  /** The length of the file that plays by default, if Mediarr has read it. */
  async function fileDuration(tx: Tx, { type, id }: ProgressTitle): Promise<number | null> {
    const table = type === 'episode' ? tvEpisodes : movies;
    const [row] = await tx
      .select({ durationMs: libraryFileDetails.durationMs })
      .from(table)
      .innerJoin(libraryFileDetails, eq(libraryFileDetails.fileId, table.libraryFileId))
      .where(eq(table.id, id));
    return row?.durationMs || null;
  }

  /** What Mediarr read from the files of an audiobook, all of them together. */
  async function audiobookDuration(tx: Tx, id: string): Promise<number | null> {
    const [row] = await tx
      .select({ durationMs: audiobooks.durationMs })
      .from(audiobooks)
      .where(eq(audiobooks.id, id));
    return row?.durationMs || null;
  }

  async function writeSession(
    tx: Tx,
    userId: string,
    audiobookId: string,
    report: SessionReport,
    position: Extract<Position, { positionMs: number }>,
    recordedAt: Date,
  ): Promise<void> {
    const isSession = and(
      eq(listeningSessions.userId, userId),
      eq(listeningSessions.audiobookId, audiobookId),
      eq(listeningSessions.id, report.id),
    );
    const [before] = await tx.select().from(listeningSessions).where(isSession);
    const session = continueSession(before ?? null, report, position, recordedAt);
    if (session === null) return;
    if (before !== undefined) await tx.update(listeningSessions).set(session).where(isSession);
    else {
      await tx.insert(listeningSessions).values({ id: report.id, userId, audiobookId, ...session });
    }
  }

  /** The other episodes in the same file, which end when it does. */
  async function episodesInSameFile(tx: Tx, episodeId: string): Promise<string[]> {
    const [own] = await tx
      .select({
        seasonId: tvEpisodes.seasonId,
        libraryFileId: tvEpisodes.libraryFileId,
        filePath: tvEpisodes.filePath,
      })
      .from(tvEpisodes)
      .where(eq(tvEpisodes.id, episodeId));
    if (own === undefined) return [];
    const { seasonId, libraryFileId, filePath } = own;
    const same = [
      ...(libraryFileId === null ? [] : [eq(tvEpisodes.libraryFileId, libraryFileId)]),
      ...(filePath === null ? [] : [eq(tvEpisodes.filePath, filePath)]),
    ];
    if (same.length === 0) return [];
    const rows = await tx
      .select({ id: tvEpisodes.id })
      .from(tvEpisodes)
      .where(and(eq(tvEpisodes.seasonId, seasonId), ne(tvEpisodes.id, episodeId), or(...same)));
    return rows.map((row) => row.id);
  }

  /** What marking a title is about: itself, or the episodes of a series. */
  async function targets(
    tx: Tx,
    target: PlayedTarget,
    played: boolean,
  ): Promise<{ type: ProgressTitleType; ids: string[] } | 'not_found' | 'no_file'> {
    const title = await findAndHold(tx, target);
    if (title === null) return 'not_found';
    if (target.type !== 'series') {
      return played && !title.hasFile ? 'no_file' : { type: target.type, ids: [target.id] };
    }
    const episodes = await tx
      .select({ id: tvEpisodes.id })
      .from(tvEpisodes)
      .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
      .where(
        and(
          eq(tvSeasons.seriesId, target.id),
          target.seasonNumber === undefined
            ? undefined
            : eq(tvSeasons.seasonNumber, target.seasonNumber),
          played ? tvEpisodeHasFile() : undefined,
        ),
      )
      // In the order of `hold`, which says why.
      .orderBy(asc(tvEpisodes.id))
      .for('key share', { of: tvEpisodes });
    if (episodes.length === 0) return 'no_file';
    return { type: 'episode', ids: episodes.map((row) => row.id) };
  }

  /**
   * Per series, the unfinished episode played last. With `seriesIds`, of
   * those, also when the user is not interested in them.
   */
  async function startedEpisodes(
    userId: string,
    seriesIds?: readonly string[],
  ): Promise<ContinueEntry[]> {
    const rows = await db
      .select({
        seriesId: tvSeasons.seriesId,
        episode: EPISODE,
        state: STATE,
        canPlay: canPlayFile(tvEpisodes),
      })
      .from(titleProgress)
      .innerJoin(tvEpisodes, eq(tvEpisodes.id, titleProgress.episodeId))
      .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
      .where(
        and(
          eq(titleProgress.userId, userId),
          isNotNull(titleProgress.positionMs),
          tvEpisodeHasFile(),
          seriesIds === undefined
            ? notExists(
                db
                  .select({ id: titleNotInterested.id })
                  .from(titleNotInterested)
                  .where(
                    and(
                      eq(titleNotInterested.userId, userId),
                      eq(titleNotInterested.seriesId, tvSeasons.seriesId),
                    ),
                  ),
              )
            : inArray(tvSeasons.seriesId, [...seriesIds]),
        ),
      )
      // Marking a series gives its episodes the same time: then the first one, specials last.
      .orderBy(
        desc(titleProgress.recordedAt),
        sql`${tvSeasons.seasonNumber} = 0`,
        asc(tvSeasons.seasonNumber),
        EPISODE_ORDER,
        EPISODE_TEXT,
      );
    const started = new Map<string, ContinueEntry>();
    for (const { seriesId: id, episode, state, canPlay } of rows) {
      if (started.has(id)) continue;
      const title = { type: 'series' as const, id };
      started.set(id, { title, episode, state, canPlay, at: state.recordedAt });
    }
    // The episode can be an old one, while the user went on with others.
    for (const { id, at } of await lastFinished(userId, [...started.keys()])) {
      const entry = started.get(id);
      if (entry !== undefined && at !== null && at > entry.at) entry.at = at;
    }
    return [...started.values()];
  }

  /** When the user last finished an episode of each series, specials included. */
  async function lastFinished(
    userId: string,
    seriesIds: readonly string[],
  ): Promise<{ id: string; at: Date | null }[]> {
    const found = await Promise.all(
      chunks(seriesIds).map((chunk) =>
        db
          .select({ id: tvSeasons.seriesId, at: max(titleProgress.playedAt) })
          .from(titleProgress)
          .innerJoin(tvEpisodes, eq(tvEpisodes.id, titleProgress.episodeId))
          .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
          .where(and(eq(titleProgress.userId, userId), inArray(tvSeasons.seriesId, chunk)))
          .groupBy(tvSeasons.seriesId),
      ),
    );
    return found.flat();
  }

  /**
   * Per series, the first episode not played after the one finished last, if
   * it has a file. Specials are not part of the order. When a whole season was
   * marked at once, its last episode counts as the one finished last.
   */
  async function nextEpisodes(
    userId: string,
    seriesIds?: readonly string[],
  ): Promise<ContinueEntry[]> {
    const rows = await db.execute<{
      series_id: string;
      id: string;
      season_number: number;
      episode_number: string;
      title: string | null;
      still_url: string | null;
      can_play: boolean;
      at_ms: number;
    }>(sql`
      with finished as (
        select distinct on (${tvSeasons.seriesId})
          ${tvSeasons.seriesId} as series_id,
          ${tvSeasons.seasonNumber} as season_number,
          ${EPISODE_ORDER} as episode_order,
          ${EPISODE_TEXT} as episode_text,
          ${titleProgress.playedAt} as played_at
        from ${titleProgress}
        join ${tvEpisodes} on ${tvEpisodes.id} = ${titleProgress.episodeId}
        join ${tvSeasons} on ${tvSeasons.id} = ${tvEpisodes.seasonId}
        where ${titleProgress.userId} = ${userId}
          and ${titleProgress.playedAt} is not null
          and ${tvSeasons.seasonNumber} > 0
          and ${
            seriesIds === undefined
              ? sql`not exists (
                  select 1 from ${titleNotInterested}
                  where ${titleNotInterested.userId} = ${userId}
                    and ${titleNotInterested.seriesId} = ${tvSeasons.seriesId}
                )`
              : inArray(tvSeasons.seriesId, [...seriesIds])
          }
        order by ${tvSeasons.seriesId}, ${titleProgress.playedAt} desc,
          ${tvSeasons.seasonNumber} desc, ${EPISODE_ORDER} desc, ${EPISODE_TEXT} desc
      )
      select finished.series_id, next.id, next.season_number, next.episode_number, next.title,
        next.still_url, next.can_play,
        (extract(epoch from greatest(finished.played_at, next.added_at)) * 1000)::float8 as at_ms
      from finished
      cross join lateral (
        select ${tvEpisodes.id} as id, ${tvSeasons.seasonNumber} as season_number,
          ${tvEpisodes.episodeNumber} as episode_number, ${tvEpisodes.title} as title,
          ${tvEpisodes.stillUrl} as still_url, ${tvEpisodes.addedAt} as added_at,
          ${tvEpisodeHasFile()} as has_file, ${canPlayFile(tvEpisodes)} as can_play
        from ${tvEpisodes}
        join ${tvSeasons} on ${tvSeasons.id} = ${tvEpisodes.seasonId}
        where ${tvSeasons.seriesId} = finished.series_id
          and (${tvSeasons.seasonNumber}, ${EPISODE_ORDER}, ${EPISODE_TEXT})
            > (finished.season_number, finished.episode_order, finished.episode_text)
          and not exists (
            select 1 from ${titleProgress}
            where ${titleProgress.episodeId} = ${tvEpisodes.id}
              and ${titleProgress.userId} = ${userId}
              and ${titleProgress.playedAt} is not null
          )
        order by ${tvSeasons.seasonNumber}, ${EPISODE_ORDER}, ${EPISODE_TEXT}
        limit 1
      ) next
      where next.has_file
    `);
    return [...rows].map((row) => ({
      title: { type: 'series', id: row.series_id },
      episode: {
        id: row.id,
        seasonNumber: row.season_number,
        episodeNumber: row.episode_number,
        title: row.title,
        stillUrl: row.still_url,
      },
      state: null,
      canPlay: row.can_play,
      at: new Date(row.at_ms),
    }));
  }

  const latestFirst = (a: ContinueEntry, b: ContinueEntry) => b.at.getTime() - a.at.getTime();

  /** One entry per series: the episode started last, or else the next one. */
  async function seriesToContinue(
    userId: string,
    seriesIds?: readonly string[],
  ): Promise<ContinueEntry[]> {
    const [started, next] = await Promise.all([
      startedEpisodes(userId, seriesIds),
      nextEpisodes(userId, seriesIds),
    ]);
    const entries = new Map<string, ContinueEntry>();
    for (const entry of [...started, ...next]) {
      if (!entries.has(entry.title.id)) entries.set(entry.title.id, entry);
    }
    return [...entries.values()];
  }

  async function overviews(
    userId: string,
    seriesIds: readonly string[],
  ): Promise<Map<string, SeriesOverview>> {
    if (seriesIds.length === 0) return new Map();
    const isPlayed = sql`${titleProgress.playedAt} is not null`;
    const isRegular = sql`${tvSeasons.seasonNumber} > 0`;
    const ofUser = and(
      eq(titleProgress.episodeId, tvEpisodes.id),
      eq(titleProgress.userId, userId),
    );
    const withFile = and(inArray(tvSeasons.seriesId, [...seriesIds]), tvEpisodeHasFile());
    const [counts, first, toContinue] = await Promise.all([
      db
        .select({
          id: tvSeasons.seriesId,
          // Null without a regular episode: then the specials decide.
          played: sql<boolean>`coalesce(bool_and(${isPlayed}) filter (where ${isRegular}), bool_and(${isPlayed}))`,
        })
        .from(tvEpisodes)
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .leftJoin(titleProgress, ofUser)
        .where(withFile)
        .groupBy(tvSeasons.seriesId),
      db
        .selectDistinctOn([tvSeasons.seriesId], { id: tvSeasons.seriesId, episode: EPISODE })
        .from(tvEpisodes)
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .leftJoin(titleProgress, ofUser)
        .where(and(withFile, canPlayFile(tvEpisodes)))
        .orderBy(
          asc(tvSeasons.seriesId),
          desc(isRegular),
          asc(isPlayed),
          asc(tvSeasons.seasonNumber),
          EPISODE_ORDER,
          EPISODE_TEXT,
        ),
      seriesToContinue(userId, seriesIds),
    ]);
    const firsts = new Map(first.map(({ id, episode }) => [id, episode]));
    const currents = new Map(toContinue.map((entry) => [entry.title.id, entry]));
    return new Map(
      counts.map(({ id, played }) => {
        const current = currents.get(id) ?? null;
        const first = firsts.get(id) ?? null;
        const play = current === null ? first : current.canPlay ? current.episode : null;
        return [id, { played, hasFile: true, current, play }];
      }),
    );
  }

  /** Those of the titles whose file the video player or the reader can open. */
  async function playable(type: ProgressTitleType, ids: readonly string[]): Promise<Set<string>> {
    // Albums play by their tracks; audiobooks have no player yet (#418).
    if (type === 'album' || type === 'audiobook') return new Set();
    if (type === 'book') {
      const books = await db
        .select({ id: bookBooks.id })
        .from(bookBooks)
        .where(and(inArray(bookBooks.id, [...ids]), bookCanBeRead(db)));
      return new Set(books.map((row) => row.id));
    }
    const table = type === 'episode' ? tvEpisodes : movies;
    const rows = await db
      .select({ id: table.id })
      .from(table)
      .where(and(inArray(table.id, [...ids]), canPlayFile(table)));
    return new Set(rows.map((row) => row.id));
  }

  async function startedMovies(userId: string): Promise<ContinueEntry[]> {
    const rows = await db
      .select({ id: movies.id, state: STATE, canPlay: canPlayFile(movies) })
      .from(titleProgress)
      .innerJoin(movies, eq(movies.id, titleProgress.movieId))
      .where(
        and(
          eq(titleProgress.userId, userId),
          isNotNull(titleProgress.positionMs),
          movieHasFile(),
          notExists(
            db
              .select({ id: titleNotInterested.id })
              .from(titleNotInterested)
              .where(
                and(eq(titleNotInterested.userId, userId), eq(titleNotInterested.movieId, movies.id)),
              ),
          ),
        ),
      );
    return rows.map(({ id, state, canPlay }) => ({
      title: { type: 'movie', id },
      episode: null,
      state,
      canPlay,
      at: state.recordedAt,
    }));
  }

  async function startedAudiobooks(
    userId: string,
    playedFrom: number | null,
  ): Promise<ContinueEntry[]> {
    const rows = await db
      .select({ id: audiobooks.id, state: STATE })
      .from(titleProgress)
      .innerJoin(audiobooks, eq(audiobooks.id, titleProgress.audiobookId))
      .where(
        and(
          eq(titleProgress.userId, userId),
          isListeningTo(playedFrom),
          audiobookHasFile(),
          notExists(
            db
              .select({ id: titleNotInterested.id })
              .from(titleNotInterested)
              .where(
                and(
                  eq(titleNotInterested.userId, userId),
                  eq(titleNotInterested.audiobookId, audiobooks.id),
                ),
              ),
          ),
        ),
      );
    return rows.map(({ id, state }) => ({
      title: { type: 'audiobook', id },
      episode: null,
      state,
      // As in `playable`: there is no player yet (#418).
      canPlay: false,
      at: state.recordedAt,
    }));
  }

  async function startedBooks(userId: string): Promise<ContinueEntry[]> {
    const rows = await db
      .select({
        id: bookBooks.id,
        state: STATE,
        canPlay: sql<boolean>`${bookCanBeRead(db)}`,
      })
      .from(titleProgress)
      .innerJoin(bookBooks, eq(bookBooks.id, titleProgress.bookId))
      .where(
        and(
          eq(titleProgress.userId, userId),
          isNotNull(titleProgress.place),
          // As `isInTheMiddle` has it. The column holds fewer digits than a plain 0.9.
          or(isNull(titleProgress.playedAt), sql`${titleProgress.fraction} < ${PLAYED_FROM}::real`),
          bookHasFile(db),
          notExists(
            db
              .select({ id: titleNotInterested.id })
              .from(titleNotInterested)
              .where(
                and(
                  eq(titleNotInterested.userId, userId),
                  eq(titleNotInterested.bookId, bookBooks.id),
                ),
              ),
          ),
        ),
      );
    return rows.map(({ id, state, canPlay }) => ({
      title: { type: 'book', id },
      episode: null,
      state,
      canPlay,
      at: state.recordedAt,
    }));
  }

  /** Gives one title, or the episodes of a series, the state that `next` makes of theirs. */
  async function change(
    userId: string,
    target: PlayedTarget,
    needsFile: boolean,
    next: (before: ProgressState | null, at: Date) => ProgressState,
    recordedAt: Date | null,
    remember: RememberChange,
  ): Promise<'done' | 'not_found' | 'no_file'> {
    const outcome = await asUser(userId, async (tx) => {
      const found = await targets(tx, target, needsFile);
      if (typeof found === 'string') return found;
      // Only now: a report that this waited for must not be newer.
      const at = recordedAt ?? new Date();
      const { type, ids } = found;
      const before = await states(tx, userId, type, ids);
      const changed = ids.flatMap((id) => {
        const old = before.get(id) ?? null;
        if (recordedAt !== null && old !== null && recordedAt <= old.recordedAt) return [];
        return [{ id, before: old, state: next(old, at) }];
      });
      await write(tx, userId, type, changed);
      const rows = changed.map(({ id, before: old }) => ({ id, before: old }));
      await remember({ kind: 'played', type, at, rows });
      return 'done' as const;
    });
    return outcome ?? 'not_found';
  }

  return {
    report: (userId, title, reported, recordedAt, { rule: usualRule, session } = {}) =>
      asUser(userId, async (tx) => {
        let position = reported;
        let rule = usualRule;
        if ('positionMs' in position && title.type === 'audiobook') {
          let durationMs = await audiobookDuration(tx, title.id);
          if (durationMs === null) {
            // A player that plays one file after the other may know only the length
            // of a file: good enough for a progress bar, but not to end the book.
            rule = NEVER_PLAYED;
            const { positionMs, durationMs: ofPlayer } = position;
            durationMs = ofPlayer !== null && positionMs <= ofPlayer ? ofPlayer : null;
          }
          position = { ...position, durationMs };
        } else if ('positionMs' in position && position.durationMs === null) {
          position = { ...position, durationMs: await fileDuration(tx, title) };
        }
        const isEnd = title.type === 'episode' && isPlayedAt(position);
        const inSameFile = isEnd ? await episodesInSameFile(tx, title.id) : [];
        const held = await hold(tx, title.type, [title.id, ...inSameFile]);
        const known = held.has(title.id) ? await find(tx, title) : null;
        if (known === null) return null;
        // Also when a newer position is there already: it was played after all.
        const flag = flagOf(title, known.seriesId);
        await tx
          .delete(titleNotInterested)
          .where(and(isFlag(userId, flag), lt(titleNotInterested.markedAt, recordedAt)));
        if (session !== undefined && 'positionMs' in position) {
          await writeSession(tx, userId, title.id, session, position, recordedAt);
        }

        const others = inSameFile.filter((id) => held.has(id));
        const before = await states(tx, userId, title.type, [title.id, ...others]);
        const own = moveTo(before.get(title.id) ?? null, position, recordedAt, rule);
        if (own === null) return { applied: false, state: before.get(title.id) ?? null };
        const changed = others.flatMap((id) => {
          const state = moveTo(before.get(id) ?? null, position, recordedAt);
          return state === null ? [] : [{ id, state }];
        });
        await write(tx, userId, title.type, [{ id: title.id, state: own }, ...changed]);
        return { applied: true, state: own };
      }),

    setPlayed: (userId, target, played, recordedAt, remember) =>
      change(
        userId,
        target,
        played,
        (before, at) => markPlayed(before, played, at),
        recordedAt,
        remember,
      ),

    reset: (userId, title, recordedAt, remember) =>
      change(userId, title, false, (_before, at) => resetState(at), recordedAt, remember),

    async setNotInterested(userId, title, notInterested, remember) {
      const outcome = await asUser(userId, async (tx) => {
        if ((await findAndHold(tx, title)) === null) return 'not_found' as const;
        const before = await flaggedAt(tx, userId, title);
        const at = new Date();
        const after = notInterested ? at : null;
        await writeFlag(tx, userId, title, after);
        await remember({ kind: 'not-interested', title, at, before, after });
        return 'done' as const;
      });
      return outcome ?? 'not_found';
    },

    async undo(userId, change) {
      await asUser(userId, async (tx) => {
        if (change.kind === 'not-interested') {
          const { title, at, before, after } = change;
          // Deleted in the meantime: nothing to put back.
          if ((await findAndHold(tx, title)) === null) return;
          const current = await flaggedAt(tx, userId, title);
          if (current?.getTime() !== after?.getTime()) return;
          // Playing a title ends the flag, so do not bring it back after that.
          if (before !== null && (await changedSince(tx, userId, title, at))) return;
          await writeFlag(tx, userId, title, before);
          return;
        }
        const { type, at, rows } = change;
        // Without those that were removed in the meantime.
        const held = await hold(
          tx,
          type,
          rows.map((row) => row.id),
        );
        const current = await states(tx, userId, type, [...held]);
        const untouched = rows.filter(
          (row) => current.get(row.id)?.recordedAt.getTime() === at.getTime(),
        );
        const created = untouched.filter((row) => row.before === null).map((row) => row.id);
        for (const chunk of chunks(created)) {
          await tx
            .delete(titleProgress)
            .where(
              and(
                eq(titleProgress.userId, userId),
                inArray(titleProgress[PROGRESS_COLUMN[type]], chunk),
              ),
            );
        }
        await write(
          tx,
          userId,
          type,
          untouched.flatMap(({ id, before }) => (before === null ? [] : [{ id, state: before }])),
        );
      });
    },

    async title(userId, title) {
      const known = await find(db, title);
      if (known === null) return null;
      const [found, flagged] = await Promise.all([
        states(db, userId, title.type, [title.id]),
        flaggedAt(db, userId, flagOf(title, known.seriesId)),
      ]);
      return {
        state: found.get(title.id) ?? null,
        notInterested: flagged !== null,
        hasFile: known.hasFile,
      };
    },

    async series(userId, seriesId) {
      if ((await find(db, { type: 'series', id: seriesId })) === null) return null;
      const [rows, flagged, found] = await Promise.all([
        db
          .select({ episodeId: tvEpisodes.id, state: STATE })
          .from(titleProgress)
          .innerJoin(tvEpisodes, eq(tvEpisodes.id, titleProgress.episodeId))
          .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
          .where(and(eq(titleProgress.userId, userId), eq(tvSeasons.seriesId, seriesId))),
        flaggedAt(db, userId, { type: 'series', id: seriesId }),
        overviews(userId, [seriesId]),
      ]);
      const overview = found.get(seriesId);
      return {
        notInterested: flagged !== null,
        played: overview?.played ?? false,
        hasFile: overview !== undefined,
        current: overview?.current?.episode ?? null,
        play: overview?.play ?? null,
        episodes: rows.filter(({ state }) => state.playedAt !== null || isInTheMiddle(state)),
      };
    },

    async lookUp(userId, type, ids) {
      const [found, canPlay] = await Promise.all([
        states(db, userId, type, ids),
        playable(type, ids),
      ]);
      return new Map(
        ids.map((id) => [id, { state: found.get(id) ?? null, canPlay: canPlay.has(id) }]),
      );
    },

    overviews,

    async toContinue(userId, types, audiobooksPlayedFrom) {
      const entries = await Promise.all([
        types.has('series') ? seriesToContinue(userId) : [],
        types.has('movie') ? startedMovies(userId) : [],
        types.has('book') ? startedBooks(userId) : [],
        types.has('audiobook') ? startedAudiobooks(userId, audiobooksPlayedFrom) : [],
      ]);
      return entries.flat().sort(latestFirst);
    },

    async notInterested(userId) {
      const rows = await db
        .select({
          id: sql<string>`coalesce(${titleNotInterested.seriesId}, ${titleNotInterested.movieId}, ${titleNotInterested.albumId}, ${titleNotInterested.bookId}, ${titleNotInterested.audiobookId})`,
        })
        .from(titleNotInterested)
        .where(eq(titleNotInterested.userId, userId));
      return new Set(rows.map((row) => row.id));
    },
  };
}
