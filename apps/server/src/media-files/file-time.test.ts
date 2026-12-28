import { describe, expect, it } from 'vitest';
import { storedModifiedAt } from './file-time.js';

describe('storedModifiedAt', () => {
  it('keeps a date to the millisecond', () => {
    expect(storedModifiedAt({ mtimeMs: 1_700_000_000_123n })).toEqual(new Date(1_700_000_000_123));
    expect(storedModifiedAt({ mtimeMs: -1000n })).toEqual(new Date(-1000));
  });

  // Not on a real file: many filesystems cannot hold such dates.
  it.each([
    ['the year 10000', 253_402_300_800_000n],
    ['a date JavaScript does not know', 18_446_744_073_709_551_615n],
    ['a date before the year 1', -62_135_596_800_001n],
  ])('replaces %s, which Postgres does not take', (_name, mtimeMs) => {
    expect(storedModifiedAt({ mtimeMs })).toEqual(new Date(0));
  });
});
