import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { hasFile, movieHasFile, type MovieFileSlots } from './has-file.js';

function slots(overrides: Partial<MovieFileSlots> = {}): MovieFileSlots {
  return { mediaItemId: null, filePath: null, ...overrides };
}

/**
 * One case table for the rule (#638's acceptance): both file slots unset,
 * each set alone, and both set. The JS form is the semantics; the SQL form
 * is checked for shape below — the missing list, the sweep and the
 * statistics tests pin it into the queries that consume it.
 */
describe('the has-file rule (#638)', () => {
  const cases: Array<{ name: string; row: MovieFileSlots; has: boolean }> = [
    { name: 'no file path and no media item is not in the library', row: slots(), has: false },
    {
      name: 'a file path alone is a file',
      row: slots({ filePath: '/media/movies/metropolis.mkv' }),
      has: true,
    },
    {
      name: 'a media item alone is a file',
      row: slots({ mediaItemId: 'item-1' }),
      has: true,
    },
    {
      name: 'both slots set is still one file',
      row: slots({ mediaItemId: 'item-1', filePath: '/media/movies/metropolis.mkv' }),
      has: true,
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      expect(hasFile(testCase.row), testCase.name).toBe(testCase.has);
    });
  }
});

describe('movieHasFile — the SQL mirror (#638)', () => {
  it('or()s the two file columns of movies', () => {
    const { sql } = new PgDialect().sqlToQuery(movieHasFile());
    expect(sql).toContain('"movies"."file_path" is not null');
    expect(sql).toContain('"movies"."media_item_id" is not null');
    expect(sql).toContain(' or ');
  });
});