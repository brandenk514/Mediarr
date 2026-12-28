import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { hasFile, tvEpisodeHasFile, type EpisodeFileSlots } from './has-file.js';

function slots(overrides: Partial<EpisodeFileSlots> = {}): EpisodeFileSlots {
  return { mediaItemId: null, filePath: null, libraryFileGone: false, ...overrides };
}

/**
 * One case table for the rule (#638's acceptance): both file slots unset,
 * each set alone, and both set — plus the gone mark of the row's library
 * file (#639 review): a file the scanner has marked gone is no file, and
 * a linked media-server item is the one exception. The JS form is the
 * semantics; the SQL form is checked for shape below — the store, sweep
 * and statistics tests pin it into the queries that consume it.
 */
describe('the has-file rule (#638)', () => {
  const cases: Array<{ name: string; row: EpisodeFileSlots; has: boolean }> = [
    { name: 'no file path and no media item is not in the library', row: slots(), has: false },
    {
      name: 'a file path alone is a file',
      row: slots({ filePath: '/media/shows/s01e01.mkv' }),
      has: true,
    },
    {
      name: 'a media item alone is a file',
      row: slots({ mediaItemId: 'item-1' }),
      has: true,
    },
    {
      name: 'both slots set is still one file',
      row: slots({ mediaItemId: 'item-1', filePath: '/media/shows/s01e01.mkv' }),
      has: true,
    },
    // #639 review: the row keeps its file_path after the file is deleted,
    // but a library file the scanner has marked gone is no file — the
    // wanted searches must see the episode as missing again.
    {
      name: 'a file path whose library file is marked gone is not a file',
      row: slots({ filePath: '/media/shows/s01e01.mkv', libraryFileGone: true }),
      has: false,
    },
    {
      name: 'a marked-gone file is a file while a media item is linked',
      row: slots({
        mediaItemId: 'item-1',
        filePath: '/media/shows/s01e01.mkv',
        libraryFileGone: true,
      }),
      has: true,
    },
    {
      name: 'a gone mark without a file path is still no file',
      row: slots({ libraryFileGone: true }),
      has: false,
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      expect(hasFile(testCase.row), testCase.name).toBe(testCase.has);
    });
  }
});

describe('tvEpisodeHasFile — the SQL mirror (#638)', () => {
  it('or()s the media item with the file path whose library file is not gone', () => {
    const { sql } = new PgDialect().sqlToQuery(tvEpisodeHasFile());
    expect(sql).toContain(
      '("tv_episodes"."media_item_id" is not null or ("tv_episodes"."file_path" is not null and not ' +
        '(exists (select 1 from library_files lf where lf.id = "tv_episodes"."library_file_id" ' +
        'and lf.gone_at is not null))))',
    );
    // The gone mark reads a null library-file link as "not gone" — a row
    // synced from the media server carries no library file of its own.
    expect(sql).toContain('"tv_episodes"."library_file_id"');
  });
});