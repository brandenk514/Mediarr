import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  THEATRICAL_AVAILABILITY_DAYS,
  movieIsReleased,
  movieReleased,
  movieReleasedOn,
  utcToday,
  type MovieReleaseRuleInputs,
} from './release.js';

/** A fixed "today" so every case in the table is deterministic (#519). */
const NOW = new Date('2026-12-26T12:00:00.000Z');
const TODAY = '2026-12-26';

function inputs(overrides: Partial<MovieReleaseRuleInputs> = {}): MovieReleaseRuleInputs {
  return {
    theatricalReleaseDate: null,
    digitalReleaseDate: null,
    physicalReleaseDate: null,
    year: null,
    ...overrides,
  };
}

/**
 * One case table for the whole rule (#519's acceptance): every date
 * combination including none, the boundaries, and dates that move in
 * either direction. The JS form is the semantics; the SQL form is checked
 * for shape and parameters below — the store and statistics tests pin it
 * into the queries that consume it.
 */
describe('the released rule (#519)', () => {
  const cases: Array<{
    name: string;
    row: MovieReleaseRuleInputs;
    releasedOn: string | null;
    released: boolean;
  }> = [
    {
      name: 'no date and no year is searched as today',
      row: inputs(),
      releasedOn: null,
      released: true,
    },
    {
      name: 'a year-only movie is released once that year is over',
      row: inputs({ year: 2025 }),
      releasedOn: '2026-01-01',
      released: true,
    },
    {
      name: 'the current year is not over yet',
      row: inputs({ year: 2026 }),
      releasedOn: '2027-01-01',
      released: false,
    },
    {
      name: 'a future year waits for itself',
      row: inputs({ year: 2027 }),
      releasedOn: '2028-01-01',
      released: false,
    },
    {
      name: 'cinema date + 90 days, on the day',
      row: inputs({ theatricalReleaseDate: '2026-09-27' }),
      releasedOn: TODAY,
      released: true,
    },
    {
      name: 'one day past the window is not yet',
      row: inputs({ theatricalReleaseDate: '2026-09-28' }),
      releasedOn: '2026-12-27',
      released: false,
    },
    {
      name: 'the cinema date outranks an older year',
      row: inputs({ theatricalReleaseDate: '2026-09-27', year: 2020 }),
      releasedOn: TODAY,
      released: true,
    },
    {
      name: 'a future cinema date outranks a passed year',
      row: inputs({ theatricalReleaseDate: '2027-06-01', year: 2020 }),
      releasedOn: '2027-08-30',
      released: false,
    },
    {
      name: 'the digital date alone governs',
      row: inputs({ digitalReleaseDate: TODAY }),
      releasedOn: TODAY,
      released: true,
    },
    {
      name: 'a future digital date waits',
      row: inputs({ digitalReleaseDate: '2026-12-27' }),
      releasedOn: '2026-12-27',
      released: false,
    },
    {
      name: 'the physical date alone governs',
      row: inputs({ physicalReleaseDate: TODAY }),
      releasedOn: TODAY,
      released: true,
    },
    {
      name: 'a future physical date waits',
      row: inputs({ physicalReleaseDate: '2027-06-01' }),
      releasedOn: '2027-06-01',
      released: false,
    },
    {
      name: 'released at the earlier of digital and physical',
      row: inputs({ digitalReleaseDate: '2026-06-01', physicalReleaseDate: '2026-09-01' }),
      releasedOn: '2026-06-01',
      released: true,
    },
    {
      name: 'the availability order does not matter',
      row: inputs({ digitalReleaseDate: '2026-09-01', physicalReleaseDate: '2026-06-01' }),
      releasedOn: '2026-06-01',
      released: true,
    },
    {
      name: 'both availability dates in the future wait for the earlier',
      row: inputs({ digitalReleaseDate: '2027-09-01', physicalReleaseDate: '2027-06-01' }),
      releasedOn: '2027-06-01',
      released: false,
    },
    {
      name: 'an availability date outranks a cinema date',
      row: inputs({ theatricalReleaseDate: '2020-01-01', digitalReleaseDate: '2026-12-01' }),
      releasedOn: '2026-12-01',
      released: true,
    },
    {
      name: 'a moved-later digital date un-releases the movie',
      row: inputs({ digitalReleaseDate: '2027-03-01' }),
      releasedOn: '2027-03-01',
      released: false,
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      expect(movieReleasedOn(testCase.row), testCase.name).toBe(testCase.releasedOn);
      expect(movieIsReleased(testCase.row, NOW), testCase.name).toBe(testCase.released);
    });
  }

  it('flips both ways when a stored release date moves (#519 acceptance)', () => {
    // Pushed later: a movie that was released is not anymore.
    expect(
      movieIsReleased(inputs({ digitalReleaseDate: '2026-12-01' }), NOW),
    ).toBe(true);
    expect(
      movieIsReleased(inputs({ digitalReleaseDate: '2027-03-01' }), NOW),
    ).toBe(false);
    // Pulled earlier: a waiting movie is released now.
    expect(
      movieIsReleased(inputs({ physicalReleaseDate: '2027-06-01' }), NOW),
    ).toBe(false);
    expect(
      movieIsReleased(inputs({ physicalReleaseDate: TODAY }), NOW),
    ).toBe(true);
    // A moved cinema date moves the +90 window with it.
    expect(
      movieIsReleased(inputs({ theatricalReleaseDate: '2026-10-01' }), NOW),
    ).toBe(false);
    expect(
      movieIsReleased(inputs({ theatricalReleaseDate: '2026-09-01' }), NOW),
    ).toBe(true);
  });

  it('evaluates on the UTC day, never a local one', () => {
    // 23:59 UTC is still 2026-12-26 everywhere; a date-only rule must not
    // drift with the server's timezone.
    const lateUtc = new Date('2026-12-26T23:59:59.999Z');
    expect(utcToday(lateUtc)).toBe(TODAY);
    expect(movieIsReleased(inputs({ digitalReleaseDate: TODAY }), lateUtc)).toBe(true);
    expect(movieIsReleased(inputs({ digitalReleaseDate: '2026-12-27' }), lateUtc)).toBe(false);
  });
});

describe('movieReleased — the SQL mirror (#519)', () => {
  it('renders every rule branch over the movies columns', () => {
    const { sql, params } = new PgDialect().sqlToQuery(movieReleased(NOW));
    // 1. Either availability date having arrived releases the movie.
    expect(sql).toContain('"movies"."digital_release_date" <=');
    expect(sql).toContain('"movies"."physical_release_date" <=');
    // 2. Else the cinema date plus the availability window — computed in
    //    JS and compared as a bare column (#519 review, run against a real
    //    Postgres): "date + <untyped parameter>" is ambiguous there
    //    (operator is not unique: date + unknown), so the SQL must never
    //    carry date arithmetic of its own.
    expect(sql).toContain('"movies"."theatrical_release_date" <=');
    expect(sql).not.toContain('"movies"."theatrical_release_date" +');
    // 3. Else the year-only bound: the year must be over.
    expect(sql).toContain('"movies"."year" <');
    // 4. Else no date and no year — searched as today.
    expect(sql).toContain('"movies"."digital_release_date" is null');
    expect(sql).toContain('"movies"."physical_release_date" is null');
    expect(sql).toContain('"movies"."theatrical_release_date" is null');
    // The bound values ride as parameters: the UTC day, the window bound
    // (today minus the availability window, as YYYY-MM-DD) and the current
    // year — never Date objects (postgres-js rejects those as query
    // parameters) and never the raw window length (an untyped number is
    // what made "date + 90" ambiguous).
    expect(params).toContain(TODAY);
    // The window bound: today minus the availability window, as the JS
    // rule computes it — the case table's boundary (theatrical 2026-09-27
    // released ON today) pins the same date here.
    expect(params).toContain('2026-09-27');
    expect(params).toContain(2026);
    expect(params).not.toContain(THEATRICAL_AVAILABILITY_DAYS);
  });
});