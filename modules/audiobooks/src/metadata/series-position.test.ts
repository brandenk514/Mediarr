import { describe, expect, it } from 'vitest';
import { parseSeriesPosition } from './series-position.js';

describe('parseSeriesPosition (#407)', () => {
  it('cleans the positions the issue names to plain numbers', () => {
    expect(parseSeriesPosition('Book 1')).toBe(1);
    expect(parseSeriesPosition('2, Dramatized Adaptation')).toBe(2);
  });

  it('takes a position that stands alone as the number it is', () => {
    expect(parseSeriesPosition('1')).toBe(1);
    expect(parseSeriesPosition('#3')).toBe(3);
    expect(parseSeriesPosition('book 4')).toBe(4);
    expect(parseSeriesPosition('Book0')).toBe(0);
    expect(parseSeriesPosition('  Book 2 ')).toBe(2);
    expect(parseSeriesPosition('Book 1 of 3')).toBe(1);
  });

  it('keeps a decimal position as the decimal it is', () => {
    expect(parseSeriesPosition('1.5')).toBe(1.5);
    expect(parseSeriesPosition('0.5')).toBe(0.5);
    expect(parseSeriesPosition('2.5, Unabridged')).toBe(2.5);
  });

  it.each([
    '1 - 3',
    '1 – 3',
    '1 — 3',
    '1, 2, 3',
    '1 & 2',
    '1 and 2',
    '1 / 2',
    '1 + 2',
    'Book 1 to 3',
    'Book 1 through 3',
    'Book 1 - Book 3',
    'Book 1, Book 2',
    '#1 & #2',
    '1.5 - 2.5',
    '10 - 12',
    '1,5',
  ])('answers null for a range or a list of books: %s', (position) => {
    expect(parseSeriesPosition(position)).toBeNull();
  });

  it('keeps the number when the words behind it name no second book', () => {
    expect(parseSeriesPosition('1 - Dramatized Adaptation')).toBe(1);
    expect(parseSeriesPosition('2, 50th Anniversary Edition')).toBe(2);
  });

  it('answers null for a position that is not one number', () => {
    expect(parseSeriesPosition('1-3')).toBeNull();
    expect(parseSeriesPosition('Part II')).toBeNull();
    expect(parseSeriesPosition('')).toBeNull();
    expect(parseSeriesPosition('   ')).toBeNull();
    expect(parseSeriesPosition(null)).toBeNull();
    expect(parseSeriesPosition(undefined)).toBeNull();
  });
});