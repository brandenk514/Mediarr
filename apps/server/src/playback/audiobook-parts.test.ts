import { describe, expect, it } from 'vitest';
import { layOutParts, partAt } from './audiobook-parts.js';

describe('layOutParts', () => {
  it('puts each file where the one before it ends', () => {
    expect(layOutParts([1000, 2000, 500])).toEqual({
      parts: [
        { startMs: 0, durationMs: 1000 },
        { startMs: 1000, durationMs: 2000 },
        { startMs: 3000, durationMs: 500 },
      ],
      durationMs: 3500,
    });
  });

  it('gives a file of unknown length no time, and the book no length', () => {
    const { parts, durationMs } = layOutParts([1000, null, 500]);
    expect(parts.map(({ startMs }) => startMs)).toEqual([0, 1000, 1000]);
    expect(durationMs).toBeNull();
  });
});

describe('partAt', () => {
  const { parts } = layOutParts([1000, 2000, 500]);

  it.each([
    [0, 0, 0],
    [999, 0, 999],
    // The end of one file is the start of the next.
    [1000, 1, 0],
    [2999, 1, 1999],
    [3000, 2, 0],
    // Past the end: the end of the last one.
    [3500, 2, 500],
    [9999, 2, 500],
  ])('finds the place %i', (positionMs, index, withinMs) => {
    expect(partAt(parts, positionMs)).toEqual({ index, withinMs });
  });

  it('passes over files that take up no time', () => {
    const damaged = layOutParts([null, 1000, null, 0, 500, null]).parts;
    expect(partAt(damaged, 0)).toEqual({ index: 1, withinMs: 0 });
    expect(partAt(damaged, 1000)).toEqual({ index: 4, withinMs: 0 });
    expect(partAt(damaged, 2000)).toEqual({ index: 4, withinMs: 500 });
  });

  it('tries the first file when no length is known', () => {
    expect(partAt(layOutParts([null]).parts, 700)).toEqual({ index: 0, withinMs: 700 });
  });
});
