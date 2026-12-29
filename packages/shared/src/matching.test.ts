import { describe, expect, it } from 'vitest';
import { clearTitleYearMatch } from './matching.js';

/**
 * The clear-match rule of file identification (issue #640): the same title
 * and the same year, or one year apart with nothing else close. A tie that
 * survives the year is ambiguity — never a coin flip. The caller folds both
 * titles first (each module has its own title rules), so the rule compares
 * strings as given — the tests do the folding it expects.
 */
describe('clearTitleYearMatch', () => {
  it('finds nothing among title-unequal candidates', () => {
    expect(
      clearTitleYearMatch({ title: 'dune', year: 2021 }, [{ title: 'dune 2', year: 2021 }]),
    ).toEqual({ status: 'none' });
  });

  it('lets a lone title-equal candidate stand without a parsed year', () => {
    expect(
      clearTitleYearMatch({ title: 'the matrix', year: null }, [
        { title: 'the matrix', year: 1999 },
      ]),
    ).toEqual({ status: 'clear', match: { title: 'the matrix', year: 1999 } });
  });

  it('calls several title-equal candidates ambiguous without a parsed year', () => {
    expect(
      clearTitleYearMatch(
        { title: 'the matrix', year: null },
        [
          { title: 'the matrix', year: 1999 },
          { title: 'the matrix', year: 2010 },
        ],
      ),
    ).toEqual({ status: 'ambiguous' });
  });

  it('prefers the same year', () => {
    expect(
      clearTitleYearMatch(
        { title: 'the matrix', year: 1999 },
        [
          { title: 'the matrix', year: 2010 },
          { title: 'the matrix', year: 1999 },
        ],
      ),
    ).toEqual({ status: 'clear', match: { title: 'the matrix', year: 1999 } });
  });

  it('calls two same-year candidates ambiguous', () => {
    expect(
      clearTitleYearMatch(
        { title: 'the matrix', year: 1999 },
        [
          { title: 'the matrix', year: 1999 },
          { title: 'the matrix', year: 1999 },
        ],
      ),
    ).toEqual({ status: 'ambiguous' });
  });

  it('takes a candidate one year apart when nothing else is close', () => {
    expect(
      clearTitleYearMatch(
        { title: 'the matrix', year: 1999 },
        [{ title: 'the matrix', year: 2000 }],
      ),
    ).toEqual({ status: 'clear', match: { title: 'the matrix', year: 2000 } });
  });

  it('refuses a candidate one year apart beside an unknown year', () => {
    expect(
      clearTitleYearMatch(
        { title: 'the matrix', year: 1999 },
        [
          { title: 'the matrix', year: 2000 },
          { title: 'the matrix', year: null },
        ],
      ),
    ).toEqual({ status: 'ambiguous' });
  });

  it('refuses two candidates one year apart', () => {
    expect(
      clearTitleYearMatch(
        { title: 'the matrix', year: 1999 },
        [
          { title: 'the matrix', year: 1998 },
          { title: 'the matrix', year: 2000 },
        ],
      ),
    ).toEqual({ status: 'ambiguous' });
  });

  it('refuses a candidate two years apart', () => {
    expect(
      clearTitleYearMatch(
        { title: 'the matrix', year: 1999 },
        [{ title: 'the matrix', year: 2001 }],
      ),
    ).toEqual({ status: 'ambiguous' });
  });

  it('refuses only unknown years', () => {
    expect(
      clearTitleYearMatch(
        { title: 'the matrix', year: 1999 },
        [{ title: 'the matrix', year: null }],
      ),
    ).toEqual({ status: 'ambiguous' });
  });
});