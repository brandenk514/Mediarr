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
  it('editionHasFile or()s the media item with the file path whose library file is not gone', () => {
    const { sql } = new PgDialect().sqlToQuery(editionHasFile());
    expect(sql).toContain(
      '("book_editions"."media_item_id" is not null or ("book_editions"."file_path" is not null and not ' +
        '(exists (select 1 from library_files lf where lf.id = "book_editions"."library_file_id" ' +
        'and lf.gone_at is not null))))',
    );
    // #639 review: the gone mark reads a null library-file link as "not
    // gone" — a row synced from the media server carries no library file.
    expect(sql).toContain('"book_editions"."library_file_id"');
  });
});