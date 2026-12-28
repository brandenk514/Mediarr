import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { hasFile, tvEpisodeHasFile, type EpisodeFileSlots } from './has-file.js';

function slots(overrides: Partial<EpisodeFileSlots> = {}): EpisodeFileSlots {
  return { mediaItemId: null, filePath: null, ...overrides };
}

/**
 * One case table for the rule (#638's acceptance): both file slots unset,
 * each set alone, and both set. The JS form is the semantics; the SQL form
 * is checked for shape below — the store, sweep and statistics tests pin
 * it into the queries that consume it.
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
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      expect(hasFile(testCase.row), testCase.name).toBe(testCase.has);
    });
  }
});

describe('tvEpisodeHasFile — the SQL mirror (#638)', () => {
  it('or()s the two file columns of tv_episodes', () => {
    const { sql } = new PgDialect().sqlToQuery(tvEpisodeHasFile());
    expect(sql).toContain('"tv_episodes"."file_path" is not null');
    expect(sql).toContain('"tv_episodes"."media_item_id" is not null');
    expect(sql).toContain(' or ');
  });
});