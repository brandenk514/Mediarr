import { sql, type SQL } from 'drizzle-orm';
import { schema } from '@mediarr/db';

/**
 * How far users are in their audiobooks, for lists (#417). The rules are those
 * of `progress/rules.ts` in the server, which writes the rows.
 */

const { audiobooks, titleProgress } = schema;

/** Whose progress a list is about. */
export interface AudiobookListener {
  userId: string;
  /** From which percentage on a book counts as played, if an admin chose one. */
  playedFromPercent: number | null;
}

/**
 * Whether a row of `title_progress` is of a book that its user is in the middle
 * of. One that a percentage has ended keeps its position, and is not; one that
 * was played and then started again is.
 */
export function isListeningTo(playedFromPercent: number | null): SQL<boolean> {
  const { positionMs, durationMs, playedAt } = titleProgress;
  const from = (playedFromPercent ?? 100) / 100;
  return sql<boolean>`(${positionMs} is not null and (${playedAt} is null
    or coalesce(${positionMs}::float8 / nullif(${durationMs}, 0) < ${from}::float8, true)))`;
}

/** `value` of the listener's row of each book; null without one. */
function ofListener<T>({ userId }: AudiobookListener, value: SQL<T>): SQL<T | null> {
  return sql<T | null>`(select ${value} from ${titleProgress}
    where ${titleProgress.audiobookId} = ${audiobooks.id} and ${titleProgress.userId} = ${userId})`;
}

/** Each book has exactly one: 'notStarted', 'inProgress' or 'played'. */
export function audiobookProgress(listener: AudiobookListener): SQL<string> {
  const state = sql<string>`case when ${isListeningTo(listener.playedFromPercent)} then 'inProgress'
    when ${titleProgress.playedAt} is not null then 'played' end`;
  return sql<string>`coalesce(${ofListener(listener, state)}, 'notStarted')`;
}

/** From 0 to 1; null for a started book whose length is unknown. */
export function audiobookProgressPart(listener: AudiobookListener): SQL<number | null> {
  const { positionMs, durationMs } = titleProgress;
  const part = sql<number>`${positionMs}::float8 / nullif(${durationMs}, 0)`;
  return sql<number | null>`case ${audiobookProgress(listener)}
    when 'played' then 1 when 'notStarted' then 0 else ${ofListener(listener, part)} end`;
}

/** When the user last listened to the book or marked it; null if it is not started. */
export function audiobookListenedAt(listener: AudiobookListener): SQL<Date | null> {
  const { positionMs, playedAt, recordedAt } = titleProgress;
  return ofListener(
    listener,
    sql<Date>`case when ${positionMs} is not null or ${playedAt} is not null then ${recordedAt} end`,
  );
}
