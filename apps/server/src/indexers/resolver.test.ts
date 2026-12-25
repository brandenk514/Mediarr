/**
 * Detail-page magnet resolution tests (issue #252): the gate, the
 * solver/direct fetch routes and the static failure codes — against the
 * recorded 1337x detail-page fixture (captured 2026-12-25 through a
 * solver) and fetch/solver fakes, per the #77 convention: no live site,
 * no live solver in CI.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { HttpFetch } from '../media-servers/clients.js';
import { torrentIdFromMagnet } from '../grabs/service.js';
import { IndexerClientError } from './clients.js';
import { createMagnetResolver } from './resolver.js';
import type { IndexerSolverSettingsStore } from './solver.js';
import type { IndexerRow, IndexerStore } from './store.js';

const DETAIL_URL =
  'https://www.1337x.to/torrent/3223403/Solo-A-Star-Wars-Story-2018-BluRay-1080p-YTS-YIFY/';
/** The recorded page's info hash — torrentIdFromMagnet lowercases it. */
const INFOHASH = 'e2e457b2e77128cd20fafd0837bbdb9a4d543578';
const SOLVER_URL = 'http://solver.example.org:8191';

function fixture(name: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- every call site passes a literal fixture name; the path is anchored to this test file
  return readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');
}

function indexerRow(overrides: Partial<IndexerRow> = {}): IndexerRow {
  return {
    id: 'idx-1337x',
    name: '1337x',
    protocol: 'scraper',
    definition: '1337x',
    baseUrl: 'https://www.1337x.to',
    apiKey: null,
    categories: [],
    enabled: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    health: null,
    ...overrides,
  };
}

function fakeStore(rows: IndexerRow[]): IndexerStore {
  return {
    async list() {
      return rows;
    },
    // The resolver only reads the list; the rest of the surface is
    // irrelevant here (and a call would be a bug worth failing on).
    async getById() {
      throw new Error('unexpected store call');
    },
    async getByName() {
      throw new Error('unexpected store call');
    },
    async insert() {
      throw new Error('unexpected store call');
    },
    async update() {
      throw new Error('unexpected store call');
    },
    async remove() {
      throw new Error('unexpected store call');
    },
    async setHealth() {
      throw new Error('unexpected store call');
    },
  };
}

function fakeSolverSettings(url: string | null): IndexerSolverSettingsStore {
  return {
    async getUrl() {
      return url;
    },
    async setUrl() {
      throw new Error('unexpected solver-settings call');
    },
  };
}

interface CapturedCall {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** The fetch double: one canned reply per route, recording every call. */
function routedFetch(
  routes: { prefix: string; status?: number; body?: string; error?: Error }[],
  calls?: CapturedCall[],
): HttpFetch {
  return async (url, init) => {
    calls?.push({ url, method: init?.method, headers: init?.headers, body: init?.body });
    const route = routes.find((candidate) => url.startsWith(candidate.prefix));
    if (!route) {
      throw new Error('unexpected fetch target');
    }
    if (route.error !== undefined) {
      throw route.error;
    }
    const status = route.status ?? 200;
    const body = route.body ?? '';
    return {
      status,
      headers: { get: () => null },
      json: async () => JSON.parse(body),
      text: async () => body,
    };
  };
}

/** A solver envelope answering with `body` as the solved page. */
function solverEnvelope(body: string, status = 200): string {
  return JSON.stringify({
    status: 'ok',
    solution: { url: DETAIL_URL, status, headers: {}, response: body },
  });
}

/** Asserts the promise rejects with an IndexerClientError carrying `code`. */
async function expectClientError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(IndexerClientError);
    expect((error as IndexerClientError).code).toBe(code);
    return;
  }
  throw new Error(`Expected the resolver to reject with ${code}`);
}

describe('the magnet-resolver gate (#252)', () => {
  const refusals: { label: string; link: string; rows?: IndexerRow[] }[] = [
    { label: 'another origin', link: 'https://nyaa.si/torrent/3223403/x/' },
    // The host-prefix trick: the origin is the lookalike's, not the site's.
    { label: 'a lookalike host', link: 'https://www.1337x.to.example.org/torrent/3223403/x/' },
    { label: 'a disabled indexer', link: DETAIL_URL, rows: [indexerRow({ enabled: false })] },
    {
      label: 'a definition without a detail page',
      link: 'https://apibay.org/torrent/3223403/x/',
      rows: [indexerRow({ name: 'TPB', definition: 'tpb', baseUrl: 'https://apibay.org' })],
    },
    { label: 'a path the pattern does not match', link: 'https://www.1337x.to/user/Branden/' },
    { label: 'an unknown definition', link: DETAIL_URL, rows: [indexerRow({ definition: 'no-such-site' })] },
    { label: 'a malformed link', link: 'not a url' },
  ];

  for (const refusal of refusals) {
    it(`refuses ${refusal.label} without making a request`, async () => {
      const calls: CapturedCall[] = [];
      const resolver = createMagnetResolver({
        store: fakeStore(refusal.rows ?? [indexerRow()]),
        fetchImpl: routedFetch([{ prefix: 'https://', body: fixture('1337x-detail.html') }], calls),
      });
      expect(await resolver.canResolve(refusal.link)).toBe(false);
      await expectClientError(resolver.resolve(refusal.link), 'not_resolvable');
      expect(calls).toHaveLength(0);
    });
  }

  it('accepts a detail link on an enabled row\'s own origin', async () => {
    const calls: CapturedCall[] = [];
    const resolver = createMagnetResolver({
      store: fakeStore([indexerRow()]),
      fetchImpl: routedFetch([{ prefix: DETAIL_URL, body: fixture('1337x-detail.html') }], calls),
    });
    expect(await resolver.canResolve(DETAIL_URL)).toBe(true);
    // The gate itself makes no request — only resolve fetches.
    expect(calls).toHaveLength(0);
    expect(torrentIdFromMagnet(await resolver.resolve(DETAIL_URL))).toBe(INFOHASH);
    expect(calls).toHaveLength(1);
  });

  it('keeps a mirror override working — the stored base URL wins', async () => {
    const calls: CapturedCall[] = [];
    const mirror = 'https://1337x.mirror.example';
    const link = `${mirror}/torrent/3223403/Solo-A-Star-Wars-Story/`;
    const resolver = createMagnetResolver({
      store: fakeStore([indexerRow({ baseUrl: mirror })]),
      fetchImpl: routedFetch([{ prefix: mirror, body: fixture('1337x-detail.html') }], calls),
    });
    expect(await resolver.canResolve(link)).toBe(true);
    expect(torrentIdFromMagnet(await resolver.resolve(link))).toBe(INFOHASH);
    expect(calls.map((call) => call.url)).toEqual([link]);
  });
});

describe('the magnet-resolver fetch routes (#252)', () => {
  it('returns the recorded page\'s magnet on the direct route, with browser headers', async () => {
    const calls: CapturedCall[] = [];
    const resolver = createMagnetResolver({
      store: fakeStore([indexerRow()]),
      fetchImpl: routedFetch([{ prefix: DETAIL_URL, body: fixture('1337x-detail.html') }], calls),
    });
    const magnet = await resolver.resolve(DETAIL_URL);
    expect(magnet.startsWith(`magnet:?xt=urn:btih:${INFOHASH.toUpperCase()}&`)).toBe(true);
    expect(magnet).toContain('dn=Solo%3A');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(DETAIL_URL);
    // The scraper's browser-like baseline headers (#244) ride along.
    expect(calls[0]!.headers?.['User-Agent']).toContain('Mozilla');
  });

  it('routes a needsSolver definition through the configured solver', async () => {
    const calls: CapturedCall[] = [];
    const resolver = createMagnetResolver({
      store: fakeStore([indexerRow()]),
      solverSettings: fakeSolverSettings(SOLVER_URL),
      fetchImpl: routedFetch(
        [{ prefix: SOLVER_URL, body: solverEnvelope(fixture('1337x-detail.html')) }],
        calls,
      ),
    });
    expect(torrentIdFromMagnet(await resolver.resolve(DETAIL_URL))).toBe(INFOHASH);
    // One POST to the solver's command endpoint — the detail URL travels
    // in the request body, never as the fetch target.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${SOLVER_URL}/v1`);
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.body).toContain('"cmd":"request.get"');
    expect(calls[0]!.body).toContain(DETAIL_URL);
  });
});

describe('the magnet-resolver failure codes (#252)', () => {
  function resolverFor(route: { prefix: string; status?: number; body?: string; error?: Error }) {
    return createMagnetResolver({
      store: fakeStore([indexerRow()]),
      fetchImpl: routedFetch([route]),
    });
  }

  it('maps a delivered page without a magnet to no_magnet', async () => {
    await expectClientError(
      resolverFor({ prefix: DETAIL_URL, body: '<html><body><p>no magnet here</p></body></html>' }).resolve(
        DETAIL_URL,
      ),
      'no_magnet',
    );
  });

  it('maps a magnet without the 40-hex shape to no_magnet', async () => {
    const page = '<html><body><a href="magnet:?xt=urn:btih:tooshort">Download</a></body></html>';
    await expectClientError(resolverFor({ prefix: DETAIL_URL, body: page }).resolve(DETAIL_URL), 'no_magnet');
  });

  it('maps a gone page to the fetch layer\'s status code', async () => {
    await expectClientError(
      resolverFor({ prefix: DETAIL_URL, status: 404, body: '<html>not found</html>' }).resolve(DETAIL_URL),
      'unexpected_status_404',
    );
  });

  it('maps a solver that answered but could not deliver to solver_error', async () => {
    const resolver = createMagnetResolver({
      store: fakeStore([indexerRow()]),
      solverSettings: fakeSolverSettings(SOLVER_URL),
      fetchImpl: routedFetch([{ prefix: SOLVER_URL, body: fixture('solver-error.json') }]),
    });
    await expectClientError(resolver.resolve(DETAIL_URL), 'solver_error');
  });

  it('maps a solver that never answered to solver_unreachable', async () => {
    const resolver = createMagnetResolver({
      store: fakeStore([indexerRow()]),
      solverSettings: fakeSolverSettings(SOLVER_URL),
      fetchImpl: routedFetch([{ prefix: SOLVER_URL, error: new Error('ECONNREFUSED') }]),
    });
    await expectClientError(resolver.resolve(DETAIL_URL), 'solver_unreachable');
  });
});