import { and, eq, isNull, lt, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

/**
 * The part of the wanted query every module shares: items in `excludeIds` or
 * searched within the cooldown wait; NULL (never searched) always qualifies.
 */
export function dueForSearch(
  columns: { id: AnyPgColumn; lastWantedSearchAt: AnyPgColumn },
  cooldownBefore: Date,
  excludeIds: ReadonlySet<string>,
): SQL | undefined {
  return and(
    excludeIds.size > 0 ? notInArray(columns.id, [...excludeIds]) : undefined,
    or(isNull(columns.lastWantedSearchAt), lt(columns.lastWantedSearchAt, cooldownBefore)),
  );
}

/**
 * The search time of an item that an admin asked for with "Get all" (#595).
 * It puts the item at the front of the sweep's queue, past the cooldown, and
 * the sweep's own stamp takes it off again. Kept in the row, so that a long
 * list survives a restart and still gets only a few searches per sweep.
 */
export const ASKED_AT = new Date(0);

export function isAsked(row: { lastWantedSearchAt: Date | null }): boolean {
  return row.lastWantedSearchAt?.getTime() === ASKED_AT.getTime();
}

export function askedFor(columns: { lastWantedSearchAt: AnyPgColumn }): SQL {
  return eq(columns.lastWantedSearchAt, ASKED_AT);
}

/** What an admin asked for first, then never-searched items, then least recently searched. */
export function longestWaitingFirst(columns: { lastWantedSearchAt: AnyPgColumn }): SQL {
  return sql`coalesce(${askedFor(columns)}, false) DESC, coalesce(${columns.lastWantedSearchAt}, '-infinity'::timestamptz) ASC`;
}

/** One item that an admin asked for by hand (#595), whatever the sweep thinks of it. */
export interface WantedTarget<Row> {
  row: Row;
  /** Not whether it is wanted: it may be unmonitored, or not released yet (#519). */
  lacksFile: boolean;
  /** The stored grades of the files it has. */
  qualities: unknown[];
}

/** Which missing items "Get all" is about. */
export interface WantedQuery {
  /** As on the Wanted page. */
  q?: string;
  /** TV only. */
  seriesId?: string;
}

/** What Get (#595) needs of every module's store, next to the sweep's queries. */
export interface WantedGetStore<Row> {
  getTarget(id: string): Promise<WantedTarget<Row> | null>;
  /**
   * Moves every item that the sweep would search to the front of its queue,
   * except those it searched after `searchedBefore`. Returns how many wait there.
   */
  ask(
    query: WantedQuery,
    now: Date,
    searchedBefore: Date,
    excludeIds: ReadonlySet<string>,
  ): Promise<number>;
  /** The items at the front of the queue that the sweep will still search. */
  askedIds(now: Date): Promise<string[]>;
}
