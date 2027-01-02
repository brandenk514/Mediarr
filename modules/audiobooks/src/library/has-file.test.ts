import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { audiobookHasFile } from './has-file.js';

/**
 * The audiobooks has-file rule (#638/#639) pinned for shape — the books
 * counterpart of the same pin. The missing-files filter (#411) and the
 * recently-added list consume it; the server's tests pin it into the
 * queries that run it.
 */
describe('the audiobooks has-file rule (#638)', () => {
  it('audiobookHasFile asks for an audio file the scanner has not marked gone', () => {
    // The SQL is written across lines for reading; the shape is what pins.
    const { sql } = new PgDialect().sqlToQuery(audiobookHasFile());
    expect(sql.replace(/\s+/g, ' ')).toContain(
      'exists ( select 1 from audiobook_files af join library_files lf on lf.id = af.library_file_id ' +
        'where af.book_id = "audiobooks"."id" and af.role = \'audio\' and lf.gone_at is null )',
    );
  });

  it('covers and sidecars do not make a book present — only the audio role counts', () => {
    const { sql } = new PgDialect().sqlToQuery(audiobookHasFile());
    // The role guard is the whole point: a book whose only files are covers
    // or sidecars has no file (#411's missing-files filter means this by it).
    expect(sql).toContain("af.role = 'audio'");
    // #639 review: a file the scanner marked gone (#637) is no file.
    expect(sql).toContain('lf.gone_at is null');
  });
});