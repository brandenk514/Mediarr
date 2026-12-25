import { describe, expect, it } from 'vitest';
import { matchPlacedName, titleKey, toPlacedName } from './names.js';

describe('toPlacedName', () => {
  it.each([
    ['AC/DC', 'AC DC'],
    ['OK Computer: OKNOTOK 1997 2017', 'OK Computer OKNOTOK 1997 2017'],
    ['Who Are You?', 'Who Are You'],
    ['"Heroes"', 'Heroes'],
    ['Plain Name', 'Plain Name'],
    ['???', ''],
  ])('places %s as %s', (name, placed) => {
    expect(toPlacedName(name)).toBe(placed);
  });
});

describe('matchPlacedName', () => {
  const nameOf = (row: { name: string }) => row.name;

  it('finds a row by the name its files were placed under', () => {
    expect(matchPlacedName([{ name: 'AC/DC' }, { name: 'ABBA' }], 'AC DC', nameOf)).toEqual([
      { name: 'AC/DC' },
    ]);
  });

  it('prefers the exact name over a placed one', () => {
    expect(matchPlacedName([{ name: 'AC/DC' }, { name: 'AC DC' }], 'AC DC', nameOf)).toEqual([
      { name: 'AC DC' },
    ]);
  });

  it('answers every row a placed name can mean', () => {
    expect(matchPlacedName([{ name: 'A/B' }, { name: 'A:B' }], 'A B', nameOf)).toHaveLength(2);
  });
});

describe('titleKey', () => {
  it('ignores case and characters a path cannot hold', () => {
    expect(titleKey('Who Are You?')).toBe(titleKey('who are you'));
    expect(titleKey('Kid A')).not.toBe(titleKey('Kid B'));
  });
});
