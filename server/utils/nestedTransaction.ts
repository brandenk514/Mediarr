import type { EntityManager } from 'typeorm';

// Run the work in the manager's existing transaction context instead of
// opening a new one. Wrapping with manager.transaction() nests savepoints
// (SAVEPOINT typeorm_1) when a subscriber fires inside an active transaction,
// and TypeORM's rollback of the nested scope rolls the outer transaction back
// too, silently discarding the subscriber's writes. The SQLite path never
// wrapped and is the proven behavior; keep both engines on it. See
// https://github.com/typeorm/typeorm/issues/10209 and
// https://github.com/typeorm/typeorm/issues/11260 for the savepoint races
// that motivated dropping nesting here.
export const withNestedTransaction = <T>(
  manager: EntityManager,
  run: (manager: EntityManager) => Promise<T>
): Promise<T> => run(manager);
