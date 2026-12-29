/**
 * The clear-match rule of file identification (M25, issue #640 — shared
 * with #641 to #643, which the issue builds on the same rules). Pure
 * decision logic, no I/O.
 *
 * A candidate is a CLEAR match when the titles are equal and the years
 * agree: the same year, or one year apart with nothing closer. The caller
 * normalizes both titles first — each module has its own title rules — so
 * this compares strings as given. A tie that survives the year, or a gap
 * with something closer, is ambiguity: identification records the file as
 * unidentified with the candidates, and a person chooses (#645). It is
 * never a coin flip.
 */

/** One side of a match: a normalized title and the year, when it is known. */
export interface ClearMatchInput {
  title: string;
  year: number | null;
}

export type ClearMatch<T> =
  | { status: 'clear'; match: T }
  | { status: 'ambiguous' }
  | { status: 'none' };

/**
 * Picks the clear match among title-equal candidates. With no parsed year
 * the years prove nothing either way: a lone title-equal candidate stands
 * (the import engine's rule for a server-reported title), and several are
 * ambiguity. With a year, the same year wins; a year apart stands only
 * when nothing of the same year and nothing of unknown year is closer —
 * "one year apart with nothing else close".
 */
export function clearTitleYearMatch<T extends ClearMatchInput>(
  parsed: ClearMatchInput,
  candidates: readonly T[],
): ClearMatch<T> {
  const exact = candidates.filter((candidate) => candidate.title === parsed.title);
  if (exact.length === 0) {
    return { status: 'none' };
  }
  if (parsed.year === null) {
    const [only] = exact;
    return exact.length === 1 && only !== undefined
      ? { status: 'clear', match: only }
      : { status: 'ambiguous' };
  }
  const sameYear = exact.filter((candidate) => candidate.year === parsed.year);
  if (sameYear.length === 1) {
    const [match] = sameYear;
    return match === undefined ? { status: 'ambiguous' } : { status: 'clear', match };
  }
  if (sameYear.length > 1) {
    return { status: 'ambiguous' };
  }
  const apart = exact.filter(
    (candidate) => candidate.year !== null && Math.abs(candidate.year - parsed.year!) === 1,
  );
  const unknownYear = exact.filter((candidate) => candidate.year === null);
  if (apart.length === 1 && unknownYear.length === 0) {
    const [match] = apart;
    return match === undefined ? { status: 'ambiguous' } : { status: 'clear', match };
  }
  return { status: 'ambiguous' };
}