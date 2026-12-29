import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createTmdbTransport,
  TmdbError,
  type TmdbFetch,
  type TmdbFetchResponse,
  type TmdbTransportOptions,
} from './transport.js';

interface FakeResponseSpec {
  status: number;
  body?: unknown;
  /** Simulate an unparseable body. */
  jsonError?: boolean;
}

function fakeFetch(specs: FakeResponseSpec[]): {
  impl: TmdbFetch;
  urls: string[];
  inits: Array<{ headers?: Record<string, string> } | undefined>;
} {
  const urls: string[] = [];
  const inits: Array<{ headers?: Record<string, string> } | undefined> = [];
  let call = 0;
  const impl: TmdbFetch = async (url, init) => {
    urls.push(url);
    inits.push(init);
    const spec = specs[Math.min(call, specs.length - 1)] ?? { status: 200, body: BODY };
    call += 1;
    return {
      status: spec.status,
      json: async () => {
        if (spec.jsonError) throw new SyntaxError('not json');
        return spec.body;
      },
    } satisfies TmdbFetchResponse;
  };
  return { impl, urls, inits };
}

const BODY = { ok: true };
const schema = z.object({ ok: z.boolean() });

function okSpecs(count: number): FakeResponseSpec[] {
  return Array.from({ length: count }, () => ({ status: 200, body: BODY }));
}

function transport(overrides: Partial<TmdbTransportOptions> = {}) {
  return createTmdbTransport({
    apiKey: 'test-key',
    now: () => 1_000,
    sleep: async () => undefined,
    minRequestIntervalMs: 0,
    ...overrides,
  });
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof TmdbError && error.reason === reason,
  );
}

describe('createTmdbTransport — URL building', () => {
  it('builds URLs against the fixed host, caller query first, credential last', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: BODY }]);
    await transport({ fetchImpl: impl }).getJson(['search', 'tv'], schema, {
      query: 'game of thrones',
      page: 1,
    });

    // URLSearchParams encodes spaces as '+'; both forms are valid query encoding.
    expect(urls[0]).toBe(
      'https://api.themoviedb.org/3/search/tv?query=game+of+thrones&page=1&api_key=test-key',
    );
  });

  it('sends a v3 key as the api_key query parameter, not a header', async () => {
    const { impl, urls, inits } = fakeFetch([{ status: 200, body: BODY }]);
    await transport({ fetchImpl: impl, apiKey: 'v3key123' }).getJson(['tv', 1], schema);

    expect(urls[0]).toContain('api_key=v3key123');
    expect(inits[0]?.headers?.authorization).toBeUndefined();
  });

  it('sends a v4 read token (JWT) as a bearer header, without the query param', async () => {
    const { impl, urls, inits } = fakeFetch([{ status: 200, body: BODY }]);
    // Real v4 read tokens are JWTs whose first segment starts with "eyJ".
    const jwt = `eyJ${btoa('{"alg":"HS256"}')}.payload.sig`;
    await transport({ fetchImpl: impl, apiKey: jwt }).getJson(['tv', 1], schema);

    expect(urls[0]).not.toContain('api_key');
    expect(inits[0]?.headers?.authorization).toBe(`Bearer ${jwt}`);
  });

  it('rejects malformed numeric segments before any request leaves', async () => {
    const { impl, urls } = fakeFetch([]);
    const client = transport({ fetchImpl: impl });

    await expect(client.getJson(['tv', 1.5], schema)).rejects.toThrow(TypeError);
    await expect(client.getJson(['tv', -1], schema)).rejects.toThrow(TypeError);
    await expect(client.getJson(['tv', Number.NaN], schema)).rejects.toThrow(TypeError);
    await expect(client.getJson(['tv', 2_147_483_648], schema)).rejects.toThrow(TypeError);
    expect(urls).toHaveLength(0);
  });
});

describe('createTmdbTransport — error mapping', () => {
  const errorCases: Array<[number, string]> = [
    [401, 'unauthorized'],
    [404, 'not_found'],
    [429, 'rate_limited'],
    [500, 'upstream'],
    [503, 'upstream'],
  ];
  it.each(errorCases)('maps status %i to %s', async (status, reason) => {
    const { impl } = fakeFetch([{ status, body: BODY }]);
    await expectReason(transport({ fetchImpl: impl }).getJson(['tv', 1], schema), reason);
  });

  it('maps an unparseable body and a wrong shape to invalid_response', async () => {
    const badJson = fakeFetch([{ status: 200, jsonError: true }]);
    await expectReason(
      transport({ fetchImpl: badJson.impl }).getJson(['tv', 1], schema),
      'invalid_response',
    );

    const badShape = fakeFetch([{ status: 200, body: { nope: true } }]);
    await expectReason(
      transport({ fetchImpl: badShape.impl }).getJson(['tv', 1], schema),
      'invalid_response',
    );
  });

  it('maps thrown fetch errors to timeout / unreachable', async () => {
    const timeout: TmdbFetch = async () => {
      const error = new Error('timed out') as Error & { name: string };
      error.name = 'TimeoutError';
      throw error;
    };
    await expectReason(transport({ fetchImpl: timeout }).getJson(['tv', 1], schema), 'timeout');

    const offline: TmdbFetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expectReason(transport({ fetchImpl: offline }).getJson(['tv', 1], schema), 'unreachable');
  });

  it('never leaks the API key or upstream body into error messages', async () => {
    const { impl } = fakeFetch([{ status: 401, body: { status_message: 'invalid key secret-key' } }]);
    await transport({ fetchImpl: impl })
      .getJson(['tv', 1], schema)
      .catch((error: unknown) => {
        expect((error as Error).message).not.toContain('secret-key');
        expect((error as Error).message).toBe('tmdb request failure: unauthorized');
      });
  });
});

describe('createTmdbTransport — caching', () => {
  it('serves repeated lookups from cache until the TTL expires', async () => {
    let time = 0;
    const { impl, urls } = fakeFetch([
      { status: 200, body: BODY },
      { status: 200, body: { ok: false } },
    ]);
    const client = transport({
      fetchImpl: impl,
      now: () => time,
      cacheTtlMs: 1_000,
      minRequestIntervalMs: 0,
    });

    const first = await client.getJson(['tv', 1], schema);
    const cached = await client.getJson(['tv', 1], schema);
    expect(cached).toEqual(first);
    expect(urls).toHaveLength(1);

    time = 1_001; // TTL expired
    const refreshed = await client.getJson(['tv', 1], schema);
    expect(refreshed).toEqual({ ok: false });
    expect(urls).toHaveLength(2);
  });

  it('gives each caller its own fields when they read one URL with different schemas', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: { ok: true, title: 'Dune' } }]);
    const client = transport({ fetchImpl: impl });
    const titleSchema = z.object({ title: z.string() });

    // In parallel, sharing one request, and then from the cache.
    const [ok, title] = await Promise.all([
      client.getJson(['movie', 1], schema),
      client.getJson(['movie', 1], titleSchema),
    ]);
    expect(ok).toEqual({ ok: true });
    expect(title).toEqual({ title: 'Dune' });
    expect(await client.getJson(['movie', 1], schema)).toEqual({ ok: true });
    expect(await client.getJson(['movie', 1], titleSchema)).toEqual({ title: 'Dune' });
    expect(urls).toHaveLength(1);
  });

  it('fetches again after a body that did not match the schema', async () => {
    const { impl, urls } = fakeFetch([
      { status: 200, body: { nope: true } },
      { status: 200, body: BODY },
    ]);
    const client = transport({ fetchImpl: impl });

    await expectReason(client.getJson(['tv', 1], schema), 'invalid_response');
    expect(await client.getJson(['tv', 1], schema)).toEqual(BODY);
    expect(urls).toHaveLength(2);
  });

  it('does not cache failures', async () => {
    const { impl, urls } = fakeFetch([
      { status: 500, body: BODY },
      { status: 200, body: BODY },
    ]);
    const client = transport({ fetchImpl: impl, minRequestIntervalMs: 0 });

    await expectReason(client.getJson(['tv', 1], schema), 'upstream');
    const ok = await client.getJson(['tv', 1], schema);
    expect(ok).toEqual(BODY);
    expect(urls).toHaveLength(2);
  });

  it('evicts the oldest entry once the cache is full (#340)', async () => {
    const { impl, urls } = fakeFetch(okSpecs(10));
    const client = transport({ fetchImpl: impl, maxCacheEntries: 2, minRequestIntervalMs: 0 });

    await client.getJson(['tv', 1], schema);
    await client.getJson(['tv', 2], schema);
    await client.getJson(['tv', 3], schema); // evicts tv/1
    expect(urls).toHaveLength(3);

    await client.getJson(['tv', 1], schema); // evicted → fetched again
    expect(urls).toHaveLength(4);
    expect(urls[3]).toContain('/tv/1?');

    await client.getJson(['tv', 3], schema); // still cached
    expect(urls).toHaveLength(4);
  });

  it('sweeps expired entries before evicting a fresh one (#340)', async () => {
    let time = 0;
    const { impl, urls } = fakeFetch(okSpecs(10));
    const client = transport({
      fetchImpl: impl,
      now: () => time,
      cacheTtlMs: 1_000,
      maxCacheEntries: 2,
      minRequestIntervalMs: 0,
    });

    await client.getJson(['tv', 1], schema); // fresh until 1_000
    await client.getJson(['tv', 2], schema);
    time = 1_500;
    await client.getJson(['tv', 1], schema); // expired → refetched, fresh until 2_500
    expect(urls).toHaveLength(3);

    time = 1_600;
    await client.getJson(['tv', 3], schema); // needs room: tv/2 is expired, tv/1 is fresh
    time = 1_700;
    await client.getJson(['tv', 1], schema); // tv/1 survived the sweep — no fetch
    expect(urls).toHaveLength(4);
  });
});

describe('createTmdbTransport — throttling', () => {
  it('throttles requests to the minimum interval', async () => {
    let time = 0;
    const slept: number[] = [];
    const { impl } = fakeFetch(okSpecs(2));
    const client = transport({
      fetchImpl: impl,
      now: () => time,
      minRequestIntervalMs: 250,
      sleep: async (ms) => {
        slept.push(ms);
        time += ms;
      },
    });

    await client.getJson(['search', 'tv'], schema, { query: 'a' });
    expect(slept).toHaveLength(0); // first request is immediate
    await client.getJson(['search', 'tv'], schema, { query: 'b' });
    expect(slept).toEqual([250]);
  });

  it('spaces parallel requests by the minimum interval (#299)', async () => {
    let time = 0;
    const slept: number[] = [];
    const starts: number[] = [];
    const client = transport({
      fetchImpl: async () => {
        starts.push(time);
        return { status: 200, json: async () => BODY } satisfies TmdbFetchResponse;
      },
      now: () => time,
      minRequestIntervalMs: 250,
      sleep: async (ms) => {
        slept.push(ms);
        // Yield a macrotask (like real setTimeout) so the preceding fetch starts
        // before the fake clock advances.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        time += ms;
      },
    });

    await Promise.all([
      client.getJson(['search', 'tv'], schema, { query: 'a' }),
      client.getJson(['search', 'tv'], schema, { query: 'b' }),
      client.getJson(['search', 'tv'], schema, { query: 'c' }),
    ]);

    expect(slept).toEqual([250, 250]);
    expect(starts).toEqual([0, 250, 500]);
  });

  it('shares one upstream request between identical parallel lookups', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: BODY }]);
    const slept: number[] = [];
    const client = transport({
      fetchImpl: impl,
      minRequestIntervalMs: 250,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });

    const results = await Promise.all(
      Array.from({ length: 10 }, () => client.getJson(['search', 'tv'], schema, { query: 'a' })),
    );

    expect(urls).toHaveLength(1);
    expect(slept).toHaveLength(0);
    for (const result of results) expect(result).toEqual(BODY);
  });

  it('rejects a burst beyond the queue limit instead of queueing past the timeout', async () => {
    let time = 0;
    const starts: number[] = [];
    const client = transport({
      fetchImpl: async () => {
        starts.push(time);
        return { status: 200, json: async () => BODY };
      },
      now: () => time,
      minRequestIntervalMs: 250,
      sleep: async (ms) => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        time += ms;
      },
    });

    const results = await Promise.allSettled(
      Array.from({ length: 60 }, (_, index) =>
        client.getJson(['search', 'tv'], schema, { query: `q${index}` }),
      ),
    );

    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(60 - starts.length);
    expect(rejected.length).toBeGreaterThan(0);
    for (const { reason } of rejected) {
      expect(reason).toBeInstanceOf(TmdbError);
      expect((reason as TmdbError).reason).toBe('rate_limited');
    }
    // Every accepted request starts within the default 10 s fetch timeout.
    expect(Math.max(...starts)).toBeLessThan(10_000);

    // The queue drains, so later lookups are accepted again.
    await expect(client.getJson(['search', 'tv'], schema, { query: 'later' })).resolves.toEqual(
      BODY,
    );
  });

  it('lets background lookups wait their turn when the queue is full', async () => {
    let time = 0;
    const started: string[] = [];
    const client = transport({
      fetchImpl: async (url) => {
        started.push(new URL(url).searchParams.get('query')!);
        return { status: 200, json: async () => BODY };
      },
      now: () => time,
      minRequestIntervalMs: 250,
      sleep: async (ms) => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        time += ms;
      },
    });
    const burst = (name: string) =>
      Array.from({ length: 30 }, (_, index) =>
        client.getJson(['search', 'tv'], schema, { query: `${name}${index}` }),
      );

    const users = Promise.allSettled(burst('user'));
    const job = client.background.getJson(['tv', 1], schema, { query: 'job' });
    // The job took no place in the queue, which is still full.
    await expectReason(
      client.getJson(['search', 'tv'], schema, { query: 'late' }),
      'rate_limited',
    );

    await expect(job).resolves.toEqual(BODY);
    const refused = (await users).filter(({ status }) => status === 'rejected');
    expect(refused).toHaveLength(10);
    expect(started.at(-1)).toBe('job');
    expect(time).toBe(20 * 250);

    // One cache for both.
    await client.getJson(['tv', 1], schema, { query: 'job' });
    expect(started.filter((query) => query === 'job')).toHaveLength(1);
  });
});
