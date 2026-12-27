import { and, isNotNull, isNull, lt, lte, or, type SQL } from 'drizzle-orm';
import { schema } from '@mediarr/db';

/**
 * The released rule (#519): when a movie counts as released, and therefore
 * when the wanted sweep and the missing list pick it up.
 *
 * The rule (the owner decision recorded on #518), first match wins:
 *  1. a digital or physical release date → released at the earlier of the
 *     two;
 *  2. TMDB knows neither → released 90 days after the cinema date;
 *  3. no dates at all but a year → released once that year is over;
 *  4. no date and no year → searched as today, so nothing already in a
 *     library stops working.
 *
 * The rule exists twice on purpose: `movieReleasedOn`/`movieIsReleased`
 * answer it in JS — the DTO's `released` flag — while `movieReleased`
 * answers it in SQL, because the missing list and the sweep filter rows in
 * the database (paging and limits apply after filtering, so a JS filter
 * would underfill pages). release.test.ts pins both forms against one case
 * table so the two cannot drift.
 */

/** How long after the cinema date a movie with no digital/physical date counts as released (#519). */
export const THEATRICAL_AVAILABILITY_DAYS = 90;

/** The stored release-rule inputs of a movie row (#519). */
export interface MovieReleaseRuleInputs {
  theatricalReleaseDate: string | null;
  digitalReleaseDate: string | null;
  physicalReleaseDate: string | null;
  year: number | null;
}

/** The UTC calendar day an evaluation happens on, as YYYY-MM-DD. */
export function utcToday(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/**
 * The date a movie counts as released, or null when it counts as released
 * immediately (no date and no year). YYYY-MM-DD strings sort
 * chronologically, so the earliest availability date is the minimum.
 */
export function movieReleasedOn(inputs: MovieReleaseRuleInputs): string | null {
  const availability = [inputs.digitalReleaseDate, inputs.physicalReleaseDate]
    .filter((date): date is string => date !== null)
    .sort();
  const first = availability[0];
  if (first !== undefined) {
    return first;
  }
  if (inputs.theatricalReleaseDate !== null) {
    return addDays(inputs.theatricalReleaseDate, THEATRICAL_AVAILABILITY_DAYS);
  }
  if (inputs.year !== null) {
    // "Once that year is over": the first day of the following year.
    return `${inputs.year + 1}-01-01`;
  }
  return null;
}

/** Whether a movie counts as released on the UTC day `now` falls on. */
export function movieIsReleased(inputs: MovieReleaseRuleInputs, now: Date): boolean {
  const releasedOn = movieReleasedOn(inputs);
  return releasedOn === null || releasedOn <= utcToday(now);
}

/**
 * The released rule as a SQL condition over the movies table (#519) — the
 * query-time mirror of `movieIsReleased` for the missing-list and sweep
 * queries. NULL columns compare as NULL and the OR/AND lattice treats them
 * as not-yet, which is the rule's own fallback order: a known date wins
 * over its fallbacks, and the last branch releases everything the others
 * know nothing about.
 */
export function movieReleased(now: Date): SQL {
  const movies = schema.movies;
  const today = utcToday(now);
  const currentYear = Number(today.slice(0, 4));
  const noDigitalOrPhysical = and(
    isNull(movies.digitalReleaseDate),
    isNull(movies.physicalReleaseDate),
  );
  const noReleaseDates = and(noDigitalOrPhysical, isNull(movies.theatricalReleaseDate));
  return or(
    // 1. Released at the earlier of the digital and physical dates: either
    //    one having arrived releases the movie.
    lte(movies.digitalReleaseDate, today),
    lte(movies.physicalReleaseDate, today),
    // 2. Else the cinema date plus the availability window. The window is
    //    JS-computed and the column stays bare (#519 review, run against a
    //    real Postgres): "date + <untyped parameter>" is ambiguous there —
    //    operator is not unique: date + unknown — so the query compares the
    //    column against today minus the window instead, the same bound.
    and(
      noDigitalOrPhysical,
      isNotNull(movies.theatricalReleaseDate),
      lte(movies.theatricalReleaseDate, addDays(today, -THEATRICAL_AVAILABILITY_DAYS)),
    ),
    // 3. Else a year-only movie is released once that year is over.
    and(noReleaseDates, isNotNull(movies.year), lt(movies.year, currentYear)),
    // 4. Else no date and no year: searched as today.
    and(noReleaseDates, isNull(movies.year)),
  ) as SQL;
}