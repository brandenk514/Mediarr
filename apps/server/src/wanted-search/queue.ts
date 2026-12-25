import { and, isNull, lt, notInArray, or, sql, type SQL } from 'drizzle-orm';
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

/** Never-searched items first, then least recently searched. */
export function longestWaitingFirst(columns: { lastWantedSearchAt: AnyPgColumn }): SQL {
  return sql`coalesce(${columns.lastWantedSearchAt}, '-infinity'::timestamptz) ASC`;
}
