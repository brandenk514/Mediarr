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

/**
 * The title fold tracked titles and scene names are matched under (#640,
 * extended by #687's review): case, punctuation, accents and repeated
 * spaces folded away — file names cannot hold every character a library
 * title can ("Spider-Man: No Way Home" is a file's "Spider Man No Way
 * Home"), and a fold that only lowercases matches none of them. Both
 * sides fold the same way: the database's lower() folds none of it, so
 * the store folds its rows with this same function.
 *
 * Punctuation becomes a space and runs of it collapse to one, so "Spider-
 * Man", "Spider Man" and "Spider.Man" are one title. Apostrophes go
 * without a space, the way release names drop them ("Schindler's List" is
 * "Schindlers.List"). Latin, Greek and Cyrillic accents fold to their base
 * letters ("Amélie" is "Amelie"); in every other script the marks are
 * vowels or voicing and tell titles apart, so they stay. The result is
 * trimmed — leading and trailing separators are layout noise.
 */
export function foldTitle(title: string): string {
  return title
    .normalize('NFD')
    .replaceAll(/([\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{M}+/gu, '$1')
    .replaceAll(/['’‘ʼ`´]/g, '')
    .toLowerCase()
    // A mark behind a symbol, such as an emoji's variation selector, goes with it.
    .replaceAll(/[^\p{L}\p{M}\p{N}][^\p{L}\p{N}]*/gu, ' ')
    .trim();
}

/** The title that a person chose for a file (#645). */
export interface ChosenTitle {
  titleId: string;
  /** The episode, when a person said that too. */
  episode: { season: number; episode: number } | null;
}

/**
 * Looks up the chosen title of a file by the path that a media server reports;
 * null for none. The imports ask it first: what a person chose wins over what
 * the media server takes the file for, or the next sync would undo it.
 */
export type ChosenTitleOf = (filePath: string) => ChosenTitle | null;
