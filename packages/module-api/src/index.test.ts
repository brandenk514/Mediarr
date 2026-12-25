import { describe, expect, it, vi } from 'vitest';
import { pageOf, totalOf } from './index.js';

describe('pageOf', () => {
  const rows = [1, 2, 3, 4, 5];

  it('cuts consecutive pages without a gap or an overlap', () => {
    expect(pageOf(rows, { limit: 2 })).toEqual([1, 2]);
    expect(pageOf(rows, { limit: 2, offset: 2 })).toEqual([3, 4]);
    expect(pageOf(rows, { limit: 2, offset: 4 })).toEqual([5]);
  });

  it('is empty past the end', () => {
    expect(pageOf(rows, { limit: 2, offset: 5 })).toEqual([]);
  });

  it('answers with everything from the offset on when there is no limit', () => {
    expect(pageOf(rows, {})).toEqual(rows);
    expect(pageOf(rows, { offset: 3 })).toEqual([4, 5]);
  });
});

describe('totalOf', () => {
  it('counts in the database only when the rows are one page', async () => {
    const count = vi.fn(async () => 40);
    expect(await totalOf([1, 2], { q: 'x' }, count)).toBe(2);
    expect(count).not.toHaveBeenCalled();
    expect(await totalOf([1, 2], { limit: 2 }, count)).toBe(40);
    expect(await totalOf([], { offset: 90 }, count)).toBe(40);
  });
});
