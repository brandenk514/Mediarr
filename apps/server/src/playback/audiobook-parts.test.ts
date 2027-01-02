import { describe, expect, it } from 'vitest';
import type { FileDetails } from '../library-details/details.js';
import { chaptersOf, layOutParts, partAt, placeIn, type AudiobookPartFile } from './audiobook-parts.js';

/** A length, null for a file that does not say it, or why it does not play. */
type Given = number | null | 'damaged' | 'missing';

const file = (given: Given, index: number): AudiobookPartFile => ({
  ...{ id: `f${index}`, path: `Book/${index}.mp3`, missing: given === 'missing' },
  details:
    given === 'damaged'
      ? null
      : ({ durationMs: given === 'missing' ? 1000 : given } as unknown as FileDetails),
});
const filesOf = (...given: Given[]) => given.map(file);
const partsOf = (...given: Given[]) => layOutParts(filesOf(...given)).parts;

describe('layOutParts', () => {
  it('puts each file where the one before it ends', () => {
    expect(layOutParts(filesOf(1000, 2000, 500))).toEqual({
      parts: [
        { id: 'f0', startMs: 0, durationMs: 1000, playable: true },
        { id: 'f1', startMs: 1000, durationMs: 2000, playable: true },
        { id: 'f2', startMs: 3000, durationMs: 500, playable: true },
      ],
      durationMs: 3500,
    });
  });

  it('gives a file of unknown length no time, and the book no length', () => {
    const { parts, durationMs } = layOutParts(filesOf(1000, 'damaged', null, 500));
    expect(parts.map(({ startMs, playable }) => [startMs, playable])).toEqual([
      [0, true],
      [1000, false],
      [1000, true],
      [1000, true],
    ]);
    expect(durationMs).toBeNull();
  });

  it('keeps the place of a file that the last scan did not find', () => {
    const { parts, durationMs } = layOutParts(filesOf(500, 'missing', 500));
    expect(parts.map(({ startMs, playable }) => [startMs, playable])).toEqual([
      [0, true],
      [500, false],
      [1500, true],
    ]);
    expect(durationMs).toBe(2000);
  });
});

describe('partAt', () => {
  const parts = partsOf(1000, 2000, 500);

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

  it('passes over damaged files', () => {
    const damaged = partsOf('damaged', 1000, 'damaged', 500, 'damaged');
    expect(partAt(damaged, 0)).toEqual({ index: 1, withinMs: 0 });
    expect(partAt(damaged, 1000)).toEqual({ index: 3, withinMs: 0 });
    expect(partAt(damaged, 2000)).toEqual({ index: 3, withinMs: 500 });
  });

  it('finds files that do not say their length', () => {
    const unsized = partsOf(null, 1000, null, 500, null);
    expect(partAt(unsized, 0)).toEqual({ index: 0, withinMs: 0 });
    // A chapter begins in the file that has one, but progress may be of the other.
    expect(partAt(unsized, 1000)).toEqual({ index: 3, withinMs: 0 });
    expect(partAt(unsized, 1000, true)).toEqual({ index: 2, withinMs: 0 });
    // Only the last one can hold what is behind all the others.
    expect(partAt(unsized, 1700)).toEqual({ index: 4, withinMs: 200 });
  });

  it('tries the first file when no length is known', () => {
    expect(partAt(partsOf(null), 700)).toEqual({ index: 0, withinMs: 700 });
    expect(partAt(partsOf('damaged'), 700)).toEqual({ index: 0, withinMs: 700 });
  });
});

describe('placeIn', () => {
  const parts = partsOf(1000, null);

  it('takes the file that is named, and no place behind its end', () => {
    expect(placeIn(parts, { id: 'f0', positionMs: 5000 })).toEqual({ index: 0, withinMs: 1000 });
    expect(placeIn(parts, { id: 'f1', positionMs: 5000 })).toEqual({ index: 1, withinMs: 5000 });
    expect(parts.at(placeIn(parts, { id: 'other', positionMs: 0 }).index)).toBeUndefined();
  });
});

describe('chaptersOf', () => {
  const stored = (source: string | null, ...times: Array<[number, number]>) => ({
    ...{ title: 'Book', chaptersLocked: false },
    chapters: times.map(([startMs, endMs], index) => ({
      ...{ title: `Stored ${index}`, startMs, endMs, source },
    })),
  });
  const files = filesOf(1000, 2000, 500);

  it('keeps what the scan stored while the lengths are the same', () => {
    const chapters = chaptersOf(stored('file', [0, 1000], [1000, 3000], [3000, 3500]), files);
    expect(chapters.map(({ title }) => title)).toEqual(['Stored 0', 'Stored 1', 'Stored 2']);
    expect(chapters[0]).toEqual({ title: 'Stored 0', startMs: 0, endMs: 1000 });
  });

  it('moves them when a file has another length than the scan knew', () => {
    // The scan could not read the second file.
    const chapters = chaptersOf(stored('file', [0, 1000], [1000, 1500]), files);
    expect(chapters.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [0, 1000],
      [1000, 3000],
      [3000, 3500],
    ]);
  });

  it('leaves those of a sidecar and of a person alone', () => {
    const sidecar = stored('metadata_json', [0, 1500]);
    expect(chaptersOf(sidecar, files)).toHaveLength(1);
    const locked = { ...stored('file', [0, 1500]), chaptersLocked: true };
    expect(chaptersOf(locked, files)).toHaveLength(1);
  });

  it('keeps them when no file can be read', () => {
    expect(chaptersOf(stored('file', [0, 1000]), filesOf('damaged', 'damaged'))).toHaveLength(1);
  });
});
