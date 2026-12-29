import type {
  BookGrabRequest,
  MovieGrabRequest,
  MusicGrabRequest,
  RootFolderModule,
  TorrentAddRequest,
  TorrentAddResult,
  TvGrabRequest,
} from '@mediarr/shared';
import { DownloadClientError, type DownloadClientService } from '../download-clients/service.js';
import type { DownloadDefaultsStore } from '../download-clients/settings.js';
import type { RootFolderStore } from '../root-folders/store.js';
import { IndexerClientError } from '../indexers/clients.js';
import type { MagnetResolver } from '../indexers/resolver.js';
import type {
  DownloadGrabNewRow,
  DownloadGrabRow,
  DownloadGrabRowWithClient,
  DownloadGrabStore,
} from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class GrabError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'GrabError';
  }
}

/**
 * Modules with a grab surface (#29 ships TV, #145 movies, #161 music,
 * #176 books). The union is the compile-checked boundary: a module joins
 * it — and the scope-column switch below gains its case — exactly when
 * its grab slice ships.
 */
export type GrabModule = Extract<RootFolderModule, 'tv' | 'movies' | 'music' | 'books'>;

export interface GrabServiceDeps {
  /** The module this instance grabs for; the scope check is injected per module. */
  moduleId: GrabModule;
  grabStore: DownloadGrabStore;
  clientService: Pick<DownloadClientService, 'list' | 'addTorrent'>;
  defaultsStore: Pick<DownloadDefaultsStore, 'getDefaults'>;
  rootFolderStore: Pick<RootFolderStore, 'getById'>;
  /**
   * The module's scope existence check — TV injects a tv_series lookup
   * (#29), movies a movies lookup (#145), music an album lookup (#161),
   * books a book lookup (#176).
   */
  scopeExists: (scopeId: string) => Promise<boolean>;
  /**
   * Detail-page magnet resolution (#252): a link the resolver's gate
   * accepts — an enabled scraper row's own origin, a declared detail-page
   * path — grabs through the resolver instead of the static link rule:
   * the page is fetched only after every cheaper check has passed, and
   * the client receives the magnet it carries. Absent = the resolver is
   * disabled: only statically grabbable links pass, exactly as before.
   */
  detailResolver?: MagnetResolver;
}

export interface GrabService {
  /**
   * Pushes a release to a download client and records the grab, returning
   * the record with the client's name attached — the routes map it to the
   * wire DTO the same way the download-import surface does. The request
   * carries its module's scope id (`seriesId`/`movieId`/`albumId`/`bookId`);
   * the service writes it to the matching scope column. `options.episodeIds`
   * is the wanted sweep's in-flight scope (TV-only — #29's mapping
   * table); movie, music and book grabs carry their scope on the row
   * itself (#145/#161/#176), and manual grabs carry none (the user picks
   * the release; the import's filename attribution decides what landed).
   * A detail-page link (#252) resolves through the service's resolver
   * dependency: the client receives the page's magnet, and the recorded
   * row keeps the detail-page URL.
   */
  grab(
    request: TvGrabRequest | MovieGrabRequest | MusicGrabRequest | BookGrabRequest,
    options?: { episodeIds?: string[] },
  ): Promise<DownloadGrabRowWithClient>;
  /** Fails like a grab would when there is no download client to send it to. */
  checkClient(): Promise<void>;
  /** The series' grab history, newest first. */
  listBySeries(seriesId: string): Promise<DownloadGrabRowWithClient[]>;
  /** The movie's grab history, newest first (#145). */
  listByMovie(movieId: string): Promise<DownloadGrabRowWithClient[]>;
  /** The album's grab history, newest first (#161). */
  listByAlbum(albumId: string): Promise<DownloadGrabRowWithClient[]>;
  /** The book's grab history, newest first (#176). */
  listByBook(bookId: string): Promise<DownloadGrabRowWithClient[]>;
}

/**
 * The scope id a request carries (#29/#145/#161/#176): the module-explicit
 * wire shapes never mix, and `in` narrows the union at compile time.
 */
function scopeIdOf(
  request: TvGrabRequest | MovieGrabRequest | MusicGrabRequest | BookGrabRequest,
): string {
  if ('seriesId' in request) {
    return request.seriesId;
  }
  if ('movieId' in request) {
    return request.movieId;
  }
  return 'albumId' in request ? request.albumId : request.bookId;
}

/**
 * The scope columns a module's grab row writes (#29 anticipated these as
 * additive per-module columns; #145 adds movies', #161 music's, #176
 * books'). The exhaustive switch over the grabbable union is the
 * compile-checked mapping: a module wired without its case is a type
 * error, never a silent wrong-column write.
 */
function insertScopeFields(
  moduleId: GrabModule,
  scopeId: string,
): Pick<DownloadGrabNewRow, 'seriesId' | 'movieId' | 'albumId' | 'bookId'> {
  switch (moduleId) {
    case 'tv':
      return { seriesId: scopeId, movieId: null, albumId: null, bookId: null };
    case 'movies':
      return { seriesId: null, movieId: scopeId, albumId: null, bookId: null };
    case 'music':
      return { seriesId: null, movieId: null, albumId: scopeId, bookId: null };
    case 'books':
      return { seriesId: null, movieId: null, albumId: null, bookId: scopeId };
  }
}

/**
 * The grab-layer link rule (#29): a magnet URI or an http(s) link that
 * serves a .torrent file — the filename in the path (`/file.torrent`) or
 * in a query parameter (the Jackett shape `/dl/torrent?file=show.torrent`
 * that M4's fixtures carry). NZB links (no usenet client exists yet) and
 * comments-page links can't be pushed to a torrent client — the shared
 * torrent-link validator is deliberately more permissive than this.
 */
export function isGrabbableLink(link: string): boolean {
  if (link.startsWith('magnet:')) {
    return link.length > 'magnet:'.length;
  }
  try {
    const url = new URL(link);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return false;
    }
    if (url.pathname.toLowerCase().endsWith('.torrent')) {
      return true;
    }
    for (const value of url.searchParams.values()) {
      if (value.toLowerCase().endsWith('.torrent')) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * The info hash inside a magnet's xt= parameter — the identity a client
 * would report once it fetches the metadata. Only the 40-hex btih shape
 * matches (the vocabulary both implemented clients report); lowercased so
 * the join against client-reported ids is stable.
 */
export function torrentIdFromMagnet(link: string): string | null {
  const match = /xt=urn:btih:([0-9a-f]{40})(?:&|$)/i.exec(link);
  // The regex always captures the hash on a match; the undefined guard
  // exists for the type system, not for runtime.
  const hash = match === null ? undefined : match[1];
  return hash === undefined ? null : hash.toLowerCase();
}

/**
 * Resolver failures that say nothing about the release (#252): the site
 * timed out, refused or throttled the request, broke off mid-page or
 * answered a server error. Another try later may well succeed.
 */
const SITE_UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  'timeout',
  'unreachable',
  'rate_limited',
  'access_denied',
  // fetchFeed's code for a body that could not be read.
  'malformed_feed',
]);

function isSiteUnavailable(code: string): boolean {
  return SITE_UNAVAILABLE_CODES.has(code) || code.startsWith('unexpected_status_5');
}

/** History cap — the per-module surfaces show recent activity, not everything. */
const HISTORY_LIMIT = 100;

/**
 * The grab service (#29, movie scope #145, music scope #161, book scope
 * #176): validates a release, resolves the client (request override → the
 * module's acquisition default from #33), tags the torrent with the
 * module's default category, applies the client's stored seed limits
 * (#33's apply-at-grab half), resolves a detail-page link through the
 * injected resolver (#252), and records the grab. Built as a per-module
 * factory — the module id and the scope check are injected, so the
 * modules' grab slices reuse the machinery (#145, #161 and #176 do).
 */
export function createGrabService(deps: GrabServiceDeps): GrabService {
  /**
   * Resolves the grab's client (request override → the module's default)
   * and the category to tag with, from one acquisition-defaults read.
   */
  async function resolveClient(
    request: Pick<TvGrabRequest, 'clientId'>,
  ): Promise<{
    client: { id: string; name: string; seedRatioLimit: number | null; seedLimitMinutes: number | null };
    category: string;
  }> {
    const defaults = await deps.defaultsStore.getDefaults();
    const clientId = request.clientId ?? defaults.defaultClients[deps.moduleId];
    if (clientId === null || clientId === undefined) {
      throw new GrabError(400, 'no_default_client');
    }
    const client = (await deps.clientService.list()).find((candidate) => candidate.id === clientId);
    if (client === undefined) {
      throw new GrabError(400, 'not_found');
    }
    return { client, category: defaults.categories[deps.moduleId] };
  }

  return {
    async grab(request, options) {
      const resolver = deps.detailResolver;
      const grabbable = isGrabbableLink(request.downloadUrl);
      // Detail-page links (#252): the resolver's gate — the link's origin
      // must equal an enabled indexer's stored base URL, whose definition
      // declares a detail page matching the link's path. The gate makes
      // no request; the fetch waits until every later check has passed.
      let detailPage = false;
      if (!grabbable) {
        if (resolver === undefined || !(await resolver.canResolve(request.downloadUrl))) {
          throw new GrabError(400, 'not_grabbable');
        }
        detailPage = true;
      }
      const scopeId = scopeIdOf(request);
      if (!(await deps.scopeExists(scopeId))) {
        throw new GrabError(404, 'not_found');
      }

      // The root-folder override (#32 deferred root-folder choice at grab
      // time to the grab pipelines): it must exist and belong to this
      // module; null keeps the import sweep's earliest-root-folder default.
      let rootFolderId: string | null = null;
      if (request.rootFolderId !== undefined && request.rootFolderId !== null) {
        const rootFolder = await deps.rootFolderStore.getById(request.rootFolderId);
        if (rootFolder === null || rootFolder.moduleId !== deps.moduleId) {
          throw new GrabError(400, 'not_found');
        }
        rootFolderId = rootFolder.id;
      }

      const { client, category } = await resolveClient(request);

      const record = (
        verdict: Pick<DownloadGrabNewRow, 'torrentId' | 'status' | 'reason'>,
      ): Promise<DownloadGrabRow> =>
        deps.grabStore.insert(
          {
            moduleId: deps.moduleId,
            ...insertScopeFields(deps.moduleId, scopeId),
            title: request.title,
            // The row keeps the link as requested — for a detail-page
            // release that is the detail-page URL, not the resolved
            // magnet (#252).
            downloadUrl: request.downloadUrl,
            guid: request.guid ?? null,
            size: request.size ?? null,
            seeders: request.seeders ?? null,
            category: request.category ?? null,
            clientId: client.id,
            ...verdict,
            rootFolderId,
          },
          options?.episodeIds ?? [],
        );

      // Late resolution (#252): the only fetch a detail-page grab makes —
      // after the scope, root-folder and client checks, just before the
      // add. The client receives the resolved magnet; the grab row keeps
      // the detail-page link. (The gate above proved the resolver exists
      // for a detail-page link; the undefined guard keeps the type
      // narrow.)
      let pushLink = request.downloadUrl;
      let resolvedTorrentId: string | null = null;
      if (detailPage && resolver !== undefined) {
        let magnet: string;
        try {
          magnet = await resolver.resolve(request.downloadUrl);
        } catch (error) {
          if (!(error instanceof IndexerClientError)) {
            // Every page and fetch failure carries a static code; anything
            // else is this server's fault (a failed query, a corrupt
            // solver setting), so it surfaces as itself, unrecorded.
            throw error;
          }
          if (error.code === 'solver_unreachable') {
            // The solver is down — the release is not at fault (#252):
            // nothing is recorded, and the next sweep retries it.
            throw new GrabError(503, 'solver_unreachable');
          }
          if (error.code === 'not_resolvable') {
            // The indexer was edited since the gate check above — the
            // same answer as when the gate refuses, and no request was made.
            throw new GrabError(400, 'not_grabbable');
          }
          if (isSiteUnavailable(error.code)) {
            // The site never delivered the page — like a solver that is
            // down, no reason to hold it against the release.
            throw new GrabError(503, 'indexer_unavailable');
          }
          // The page is gone or carried no usable magnet, or the solver
          // could not deliver it: the release is at fault — its guid enters
          // the failed-grab cooldown, so the next sweep tries another
          // release (the add_rejected posture, #284).
          await record({ torrentId: null, status: 'failed', reason: 'link_unresolved' });
          throw new GrabError(502, 'link_unresolved');
        }
        resolvedTorrentId = torrentIdFromMagnet(magnet);
        if (resolvedTorrentId === null) {
          // Defense in depth: the resolver's contract is a 40-hex magnet;
          // a malformed one fails exactly like a missing one.
          await record({ torrentId: null, status: 'failed', reason: 'link_unresolved' });
          throw new GrabError(502, 'link_unresolved');
        }
        pushLink = magnet;
      }

      // The default category always classifies back to this module (#33
      // validates it at write time), so the import sweep attributes the
      // torrent without guessing.
      const addRequest: TorrentAddRequest = {
        link: pushLink,
        category,
      };
      if (client.seedRatioLimit !== null) {
        addRequest.seedRatioLimit = client.seedRatioLimit;
      }
      if (client.seedLimitMinutes !== null) {
        addRequest.seedLimitMinutes = client.seedLimitMinutes;
      }

      // A duplicate add means the content is already in the client under
      // our category — the grab still records, and the import sweep stamps
      // it like any other torrent.
      let added: TorrentAddResult;
      try {
        added = await deps.clientService.addTorrent(client.id, addRequest);
      } catch (error) {
        if (error instanceof DownloadClientError && error.code === 'add_rejected') {
          // The client is fine, the release is not (#284). On record, its
          // guid stays out of auto-search for the failed-grab cooldown, so
          // the next sweep tries another release instead of this one
          // again. No torrent id: the client never carried it.
          await record({ torrentId: null, status: 'failed', reason: 'add_rejected' });
        }
        throw error;
      }
      const row = await record({
        // The client's identity wins; otherwise the resolved magnet's
        // info hash (#252) — falling back to the request link's own for
        // plain magnet grabs.
        torrentId: added.id ?? (resolvedTorrentId ?? torrentIdFromMagnet(request.downloadUrl)),
        status: 'sent',
        reason: null,
      });
      return { ...row, clientName: client.name };
    },

    async checkClient() {
      await resolveClient({});
    },

    async listBySeries(seriesId) {
      return deps.grabStore.listBySeries(seriesId, HISTORY_LIMIT);
    },

    async listByMovie(movieId) {
      return deps.grabStore.listByMovie(movieId, HISTORY_LIMIT);
    },

    async listByAlbum(albumId) {
      return deps.grabStore.listByAlbum(albumId, HISTORY_LIMIT);
    },

    async listByBook(bookId) {
      return deps.grabStore.listByBook(bookId, HISTORY_LIMIT);
    },
  };
}