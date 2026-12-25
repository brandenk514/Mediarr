/**
 * Unit tests for the decision logic in the MCP library search (issue #217):
 * the match ranking and the truncation flag. Per
 * repo convention the drizzle query layer itself is not unit-tested
 * (stores' query methods are covered by their module tests).
 */
import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { schema } from '@mediarr/db';
import type { LibrarySearchHit } from '@mediarr/shared';
import { capGroup, matchRank } from './library-search.js';

describe('matchRank', () => {
  it('ranks the whole title first, then prefixes, with metacharacters escaped', () => {
    const { sql, params } = new PgDialect().sqlToQuery(matchRank(schema.movies.title, '50%'));
    expect(sql).toBe(
      'case when "movies"."title" ilike $1 then 0 when "movies"."title" ilike $2 then 1 else 2 end',
    );
    expect(params).toEqual(['50\\%', '50\\%%']);
  });
});

describe('capGroup', () => {
  const hit = (title: string): LibrarySearchHit => ({
    module: 'movies',
    type: 'movie',
    id: title,
    title,
    context: null,
    year: null,
    monitored: true,
  });

  it('drops the extra row and reports the truncation', () => {
    expect(capGroup([hit('a'), hit('b'), hit('c')], 2)).toEqual({
      hits: [hit('a'), hit('b')],
      truncated: true,
    });
  });

  it('reports no truncation when exactly limit rows matched', () => {
    expect(capGroup([hit('a'), hit('b')], 2)).toEqual({
      hits: [hit('a'), hit('b')],
      truncated: false,
    });
  });
});
