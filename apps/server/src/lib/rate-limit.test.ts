import { describe, expect, it } from 'vitest';
import { checkRateLimit, type RateLimitStore } from './rate-limit.js';

function createFakeStore(): RateLimitStore & { hits: Map<string, number> } {
  const hits = new Map<string, number>();
  return {
    hits,
    async increment(key) {
      const next = (hits.get(key) ?? 0) + 1;
      hits.set(key, next);
      return next;
    },
  };
}

describe('checkRateLimit', () => {
  it('allows requests up to the max', async () => {
    const store = createFakeStore();
    const options = { max: 3, windowSeconds: 900 };
    for (let i = 0; i < 3; i++) {
      expect(await checkRateLimit(store, ['rl:login:ip:1.2.3.4'], options)).toBe(true);
    }
  });

  it('blocks once the max is exceeded', async () => {
    const store = createFakeStore();
    const options = { max: 2, windowSeconds: 900 };
    await checkRateLimit(store, ['rl:login:ip:1.2.3.4'], options);
    await checkRateLimit(store, ['rl:login:ip:1.2.3.4'], options);
    expect(await checkRateLimit(store, ['rl:login:ip:1.2.3.4'], options)).toBe(false);
  });

  it('tracks keys independently', async () => {
    const store = createFakeStore();
    const options = { max: 1, windowSeconds: 900 };
    expect(await checkRateLimit(store, ['rl:login:ip:a'], options)).toBe(true);
    expect(await checkRateLimit(store, ['rl:login:ip:b'], options)).toBe(true);
    expect(await checkRateLimit(store, ['rl:login:ip:a'], options)).toBe(false);
  });

  it('requires ALL keys to be under the limit', async () => {
    const store = createFakeStore();
    const options = { max: 1, windowSeconds: 900 };
    const keys = ['rl:login:ip:x', 'rl:login:user:admin'];
    expect(await checkRateLimit(store, keys, options)).toBe(true);
    // ip key is exhausted; username key is not — still blocked
    expect(await checkRateLimit(store, keys, options)).toBe(false);
  });

  it('keeps counting while blocked (attempts do not reset the window)', async () => {
    const store = createFakeStore();
    const options = { max: 1, windowSeconds: 900 };
    await checkRateLimit(store, ['k'], options);
    await checkRateLimit(store, ['k'], options);
    await checkRateLimit(store, ['k'], options);
    expect(store.hits.get('k')).toBe(3);
  });
});