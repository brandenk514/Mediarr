import { describe, expect, it } from 'vitest';
import { seriesStatus } from './library-status.js';

describe('seriesStatus', () => {
  it.each([
    ['every aired episode', { withFile: 5, airedWithoutFile: 0, toCome: 3 }, 'available'],
    ['some of the aired episodes', { withFile: 5, airedWithoutFile: 1, toCome: 0 }, 'partly_available'],
    ['none of the aired episodes', { withFile: 0, airedWithoutFile: 6, toCome: 1 }, 'missing'],
    ['nothing, before the first one airs', { withFile: 0, airedWithoutFile: 0, toCome: 8 }, 'not_released'],
    ['no known episodes', { withFile: 0, airedWithoutFile: 0, toCome: 0 }, 'missing'],
  ])('with %s', (_what, counts, status) => {
    expect(seriesStatus(counts)).toBe(status);
  });
});
