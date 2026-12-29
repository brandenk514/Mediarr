import { describe, expect, it } from 'vitest';
import { seriesStatus } from './library-status.js';

describe('seriesStatus', () => {
  it.each([
    ['every aired episode', { withFile: 5, toCome: 3 }, true, 'available'],
    ['some of the aired episodes', { withFile: 5, airedWithoutFile: 1 }, true, 'partly_available'],
    ['none of the aired episodes', { airedWithoutFile: 6, toCome: 1 }, true, 'missing'],
    ['nothing, before the first one airs', { toCome: 8 }, null, 'not_released'],
    ['no known episodes', {}, null, 'missing'],
    ['no known episodes, before it starts', {}, false, 'not_released'],
    ['no known episodes, after it started', {}, true, 'missing'],
    ['only undated episodes', { undated: 8 }, null, 'not_released'],
    ['only undated episodes, before it starts', { undated: 8 }, false, 'not_released'],
    ['only undated episodes, after it started', { undated: 8 }, true, 'missing'],
  ])('with %s', (_what, counts, premiered, status) => {
    const none = { withFile: 0, airedWithoutFile: 0, toCome: 0, undated: 0 };
    expect(seriesStatus({ ...none, ...counts }, premiered)).toBe(status);
  });
});
