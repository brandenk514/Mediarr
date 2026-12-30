import { describe, expect, it } from 'vitest';
import { inView, keepSpot } from './sheets';

const boxes = (count: number, height: number) =>
  Array.from({ length: count }, (_, index) => ({ top: index * (height + 16), height }));

describe('inView', () => {
  it('finds every page in the window, however many fit', () => {
    expect(inView(boxes(20, 506), 0, 1800)).toEqual({ first: 0, last: 3 });
    expect(inView(boxes(20, 1200), 1300, 800)).toEqual({ first: 1, last: 1 });
    expect(inView(boxes(20, 1200), 1100, 800)).toEqual({ first: 0, last: 1 });
  });

  it('stays within the book', () => {
    expect(inView(boxes(3, 100), 5000, 800)).toEqual({ first: 2, last: 2 });
    expect(inView(boxes(1, 100), 0, 0)).toEqual({ first: 0, last: 0 });
  });
});

describe('keepSpot', () => {
  it('keeps the line at the top when a page grows', () => {
    const before = { offset: 1000, size: 800, at: 1600 };
    expect(keepSpot(before, { offset: 1250, size: 1000 })).toBe(2000);
  });

  it('keeps the middle of the width', () => {
    expect(keepSpot({ offset: 100, size: 600, at: 0 }, { offset: 0, size: 1200 }, 400)).toBe(200);
  });

  it('does not scroll before the start', () => {
    expect(keepSpot({ offset: 50, size: 600, at: 0 }, { offset: 0, size: 750 })).toBe(0);
  });
});
