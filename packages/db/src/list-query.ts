import { ilike, or, type SQL } from 'drizzle-orm';
import type { PgColumn, PgSelect } from 'drizzle-orm/pg-core';

/**
 * Escape the LIKE metacharacters so a query's % and _ stay literal.
 * Drizzle parameterizes the pattern, but LIKE itself still reads the
 * backslash escape PostgreSQL applies by default.
 */
export function escapeLikePattern(query: string): string {
  return query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Condition for "one of these columns contains the text", ignoring case.
 * No text, no condition.
 */
export function containsText(text: string | undefined, ...columns: PgColumn[]): SQL | undefined {
  if (text === undefined) return undefined;
  const pattern = `%${escapeLikePattern(text)}%`;
  return or(...columns.map((column) => ilike(column, pattern)));
}

/**
 * Limits a `$dynamic()` select to one page. The select needs an order that
 * ends in a unique column, or a row can turn up on two pages or on none.
 */
export function onPage<T extends PgSelect>(
  select: T,
  page: { limit?: number; offset?: number },
): T {
  if (page.limit !== undefined) select.limit(page.limit);
  if (page.offset !== undefined) select.offset(page.offset);
  return select;
}
