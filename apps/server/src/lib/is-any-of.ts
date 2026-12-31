import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

/**
 * Whether a uuid column has one of these ids, which have to be real ones. It is
 * for lists that can be long: `inArray` has a parameter for each id, and Postgres
 * takes 65,535 of them.
 */
export function isAnyOf(column: SQLWrapper, ids: readonly string[]): SQL {
  return sql`${column} = any(${`{${ids.join(',')}}`}::uuid[])`;
}
