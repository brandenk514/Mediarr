/**
 * Detail-page magnet resolution (issue #252): 1337x search rows link only
 * to their detail page, and the detail page is Cloudflare-walled — the
 * magnet exists only there. The resolver takes such a row's link, checks
 * the fetch gate, resolves the page through the solver wrapper (#245)
 * when the row's definition declares the site challenged, and returns the
 * magnet the page carries — the identity a grab pushes to the download
 * client and records as the torrent's info hash.
 *
 * The gate is the SSRF posture: `downloadUrl` comes from the request
 * body, so an unrestricted resolver would let a caller point the server
 * or the solver at any address. Before any request, all of:
 * - the link's origin equals the origin of an **enabled** indexer row's
 *   stored `baseUrl` (a mirror override keeps working — the stored base
 *   wins over the definition's default),
 * - that row's definition declares a detail page,
 * - the link's path matches that definition's pattern.
 * Everything else answers false (canResolve) or not_resolvable (resolve),
 * with no request made.
 *
 * The resolved value must be a magnet carrying a 40-hex info hash
 * (torrentIdFromMagnet non-null) — the vocabulary both implemented
 * download clients report. Anything else is a no_magnet failure: the page
 * was delivered, the release is not usable here.
 */
import type { HttpFetch } from '../media-servers/clients.js';
import { torrentIdFromMagnet } from '../grabs/service.js';
import { fetchFeed, IndexerClientError } from './clients.js';
import { resolveScraperDefinition } from './definitions/registry.js';
import type { ScraperDefinition, ScraperDetailPage } from './definitions/types.js';
import { fieldText, parseDocument, SCRAPER_HEADERS } from './providers/scraper.js';
import { withSolverFetch, type IndexerSolverSettingsStore } from './solver.js';
import type { IndexerStore } from './store.js';

export interface MagnetResolver {
  /**
   * The gate check (#252): whether the link could be resolved — no
   * request is made. The wanted sweeps use it to keep resolver-eligible
   * releases out of the not-grabbable filter without fetching anything.
   */
  canResolve(link: string): Promise<boolean>;
  /**
   * Resolve the link's detail page to its magnet. Re-derives the gate (a
   * row edited between the check and the resolve fails here, as
   * not_resolvable), fetches the page and returns the magnet — an
   * IndexerClientError with a static code on every failure.
   */
  resolve(link: string): Promise<string>;
}

export interface MagnetResolverDeps {
  store: IndexerStore;
  /**
   * FlareSolverr solver settings (#245); absent = the solver is disabled
   * and a challenged site answers its wall, exactly as its searches do.
   */
  solverSettings?: IndexerSolverSettingsStore;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: HttpFetch;
}

/** The declaration a link's origin and path resolve to; null = the gate refuses. */
interface ResolvedTarget {
  definition: ScraperDefinition;
  detailPage: ScraperDetailPage;
}

/**
 * The gate (#252): find the enabled row whose stored base URL shares the
 * link's origin and whose definition declares a detail page matching the
 * link's path. A malformed link, an unknown origin, a disabled row, a row
 * without a detail-page declaration, or a non-matching path all resolve
 * to null — no request is made for any of them.
 */
async function findTarget(store: IndexerStore, link: string): Promise<ResolvedTarget | null> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  for (const row of await store.list()) {
    if (!row.enabled) {
      continue;
    }
    let rowOrigin: string;
    try {
      rowOrigin = new URL(row.baseUrl).origin;
    } catch {
      continue;
    }
    if (rowOrigin !== url.origin) {
      continue;
    }
    const definition = resolveScraperDefinition(row.definition ?? undefined);
    const detailPage = definition?.detailPage;
    if (definition === undefined || detailPage === undefined) {
      continue;
    }
    // eslint-disable-next-line security/detect-non-literal-regexp -- the pattern comes from code-reviewed definitions (types.ts), anchored and kept linear (registry.test.ts enforces both)
    if (!new RegExp(detailPage.pathPattern).test(url.pathname)) {
      continue;
    }
    return { definition, detailPage };
  }
  return null;
}

export function createMagnetResolver(deps: MagnetResolverDeps): MagnetResolver {
  const fetchImpl: HttpFetch = deps.fetchImpl ?? globalThis.fetch;

  return {
    async canResolve(link) {
      return (await findTarget(deps.store, link)) !== null;
    },

    async resolve(link) {
      const target = await findTarget(deps.store, link);
      if (target === null) {
        // The gate refused — no request was made. The grab service checks
        // the gate before it gets here, so this is a row edited in the
        // meantime: a static code, never a guess.
        throw new IndexerClientError('not_resolvable');
      }
      const { definition, detailPage } = target;
      // The solver wrapper (#245): a needsSolver definition goes
      // solver-first whenever a solver is configured — the detail page is
      // behind the same wall the search pages are. Keyless: the site
      // authenticates nothing on a public page (#238).
      const solverUrl = (await deps.solverSettings?.getUrl()) ?? undefined;
      const body = await fetchFeed(
        link,
        withSolverFetch(fetchImpl, {
          solverUrl,
          needsSolver: definition.needsSolver === true,
        }),
        false,
        SCRAPER_HEADERS,
      );
      const magnet = fieldText(parseDocument(body), detailPage.magnet);
      if (magnet === null || torrentIdFromMagnet(magnet) === null) {
        // The page was delivered and carries no usable magnet — the
        // release is not grabbable here (#252's failure table).
        throw new IndexerClientError('no_magnet');
      }
      return magnet;
    },
  };
}