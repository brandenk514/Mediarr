import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { albumHasFile, trackHasFile } from './has-file.js';

/** A db that answers nothing — enough to build and render the SQL (#638). */
function renderDb(): MediarrDb {
  return drizzle(async () => ({ rows: [] }), { schema }) as unknown as MediarrDb;
}

/**
 * The music has-file rule (#638) has no JS form yet, so the case table the
 * other modules pin lives with their tests; here the two SQL forms are
 * pinned for shape. The Home and statistics tests pin them into the
 * queries that consume them.
 */
describe('the music has-file rule (#638)', () => {
  it('trackHasFile or()s the two file columns of music_tracks', () => {
    const { sql } = new PgDialect().sqlToQuery(trackHasFile());
    expect(sql).toContain('"music_tracks"."file_path" is not null');
    expect(sql).toContain('"music_tracks"."media_item_id" is not null');
    expect(sql).toContain(' or ');
  });

  it('albumHasFile adds the album item link and an EXISTS over the album tracks', () => {
    const { sql } = new PgDialect().sqlToQuery(albumHasFile(renderDb()));
    expect(sql).toContain('"music_albums"."media_item_id" is not null');
    expect(sql).toContain('exists');
    expect(sql).toContain('"music_tracks"."album_id" = "music_albums"."id"');
    expect(sql).toContain('"music_tracks"."file_path" is not null');
    expect(sql).toContain('"music_tracks"."media_item_id" is not null');
  });
});