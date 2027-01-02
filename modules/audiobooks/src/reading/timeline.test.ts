import { describe, expect, it } from 'vitest';
import { audiobookTimelineFiles } from './timeline.js';

const [OLD, SCAN, LATER] = [1, 2, 3].map((day) => new Date(Date.UTC(2027, 0, day)));
const file = (name: string, more: { missingSince?: Date; goneAt?: Date; firstSeenAt?: Date } = {}) => ({
  ...{ name, firstSeenAt: OLD!, missingSince: null, goneAt: null },
  ...more,
});
const names = (...files: ReturnType<typeof file>[]) =>
  audiobookTimelineFiles(files).map(({ name }) => name);

describe('audiobookTimelineFiles', () => {
  it('keeps the place of a file that one scan missed', () => {
    expect(names(file('a'), file('b', { missingSince: SCAN }), file('c'))).toEqual(['a', 'b', 'c']);
  });

  it('leaves out a file that a second scan missed too', () => {
    const gone = file('b', { missingSince: SCAN, goneAt: LATER });
    expect(names(file('a'), gone, file('c'))).toEqual(['a', 'c']);
    expect(names(gone)).toEqual([]);
  });

  it('leaves out what a new file took the place of', () => {
    const merged = file('book.m4b', { firstSeenAt: SCAN });
    const old = ['1.mp3', '2.mp3'].map((name) => file(name, { missingSince: SCAN }));
    expect(names(...old, merged)).toEqual(['book.m4b']);
  });

  it('keeps all when nothing was found, which is the drive', () => {
    expect(names(file('a', { missingSince: SCAN }), file('b', { missingSince: SCAN }))).toEqual(['a', 'b']);
  });
});
