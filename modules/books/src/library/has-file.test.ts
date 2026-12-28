import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { editionHasFile } from './has-file.js';

/**
 * The books has-file rule (#638) has no JS form yet, so the case table the
 * other modules pin lives with their tests; here the SQL form is pinned
 * for shape. The missing-book rule, the Home row and the statistics tests
 * pin it into the queries that consume it.
 */
describe('the books has-file rule (#638)', () => {
  it('editionHasFile or()s the two file columns of book_editions', () => {
    const { sql } = new PgDialect().sqlToQuery(editionHasFile());
    expect(sql).toContain('"book_editions"."file_path" is not null');
    expect(sql).toContain('"book_editions"."media_item_id" is not null');
    expect(sql).toContain(' or ');
  });
});