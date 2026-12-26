import { Router, type NextFunction, type Request, type Response } from 'express';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type MediarrDb } from '@mediarr/db';
import type { MediaServerType } from '@mediarr/shared';
import { decryptSecret } from '../lib/crypto.js';
import { jellyfinAuthHeaders, PROBE_TIMEOUT_MS } from './clients.js';
import { MediaServerError } from './service.js';

/**
 * The media-server artwork proxy (issue #172): streams a synced item's
 * primary image through the server so the browser never talks to the media
 * server directly and credentials never reach the client. User-scoped
 * (the music UI shows art to every signed-in user), unlike the rest of
 * /media-servers, which is admin-only infrastructure config.
 *
 * Errors are static reason codes only — upstream bodies, URLs and
 * credentials never flow into messages, mirroring the config-error rule.
 * `fetchImpl` is injectable so the proxy is testable without a live server.
 */

/** Response shape the proxy needs — the global fetch satisfies it. */
export interface ArtworkFetchResponse {
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type ArtworkFetch = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<ArtworkFetchResponse>;

/** One synced item joined to its media server — everything the proxy needs. */
export interface ArtworkItemRow {
  serverType: MediaServerType;
  serverUrl: string;
  /** AES-256-GCM ciphertext (media_servers.credential); null when unset. */
  credential: string | null;
  /** Jellyfin item id / Plex ratingKey. */
  externalId: string;
  /** Jellyfin ImageTags.Primary / Plex thumb attribute; null = no image. */
  thumbKey: string | null;
  /**
   * Jellyfin BackdropImageTags / Plex art attribute (#586). A null here is
   * a hint, not a guarantee: a row synced before the column existed has none
   * until the next walk, so the Jellyfin backdrop variant defers to the
   * item's own upstream 404.
   */
  backdropKey: string | null;
  /**
   * The item whose picture the stored backdrop really is (#586 review):
   * Jellyfin sends ParentBackdropItemId with an episode, and the show's
   * backdrop hangs on that item, not the episode's own — the walker records
   * it in details so the backdrop variant fetches from there. Null for
   * every other item and server.
   */
  parentBackdropItemId: string | null;
}

export interface MediaItemArtworkStore {
  getArtworkItem(mediaItemId: string): Promise<ArtworkItemRow | null>;
}

export function createMediaItemArtworkStore(db: MediarrDb): MediaItemArtworkStore {
  return {
    async getArtworkItem(mediaItemId) {
      const [row] = await db
        .select({
          serverType: schema.mediaServers.type,
          serverUrl: schema.mediaServers.url,
          credential: schema.mediaServers.credential,
          externalId: schema.mediaItems.externalId,
          thumbKey: schema.mediaItems.thumbKey,
          backdropKey: schema.mediaItems.backdropKey,
          // The Jellyfin episode's parent item id lives in the details jsonb
          // (the walkers' agreed spot for payload without a column, #86);
          // NULL details extract as NULL.
          parentBackdropItemId: sql<string | null>`${schema.mediaItems.details}->>'parentBackdropItemId'`,
        })
        .from(schema.mediaItems)
        // The item→server path runs through the library: media_items hangs
        // off media_libraries, and the library off its media server.
        .innerJoin(
          schema.mediaLibraries,
          eq(schema.mediaItems.mediaLibraryId, schema.mediaLibraries.id),
        )
        .innerJoin(
          schema.mediaServers,
          eq(schema.mediaLibraries.mediaServerId, schema.mediaServers.id),
        )
        .where(eq(schema.mediaItems.id, mediaItemId))
        .limit(1);
      return row ?? null;
    },
  };
}

export interface MediaItemArtworkServiceDeps {
  store: MediaItemArtworkStore;
  /** From CREDENTIAL_KEY; absent means credential operations are refused. */
  credentialKey?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: ArtworkFetch;
}

export interface ArtworkImage {
  /** Upstream image content-type, gated to image/* before it gets here. */
  contentType: string;
  bytes: Buffer;
}

export interface MediaItemArtworkService {
  /**
   * The item's primary or wide backdrop image (#586). `width` is the
   * allow-listed size the caller wants: Jellyfin resizes server-side, and
   * Plex resizes through its photo transcoder for server-local paths — a
   * page of tiles never downloads full-size pictures.
   */
  getArtwork(
    mediaItemId: string,
    artwork: { type: 'primary' | 'backdrop'; width: number },
  ): Promise<ArtworkImage>;
}

/**
 * The widths the route accepts (#586): the wide-tile size — 780, the tiles
 * are 220–360 px and most screens render them at 2× that — the legacy
 * primary default (600 — album/artist tiles render far smaller, and it
 * covers retina detail views), and the featured size.
 */
const ARTWORK_WIDTHS = [600, 780, 1280] as const;
/** Cover art is kilobytes-to-megabytes; anything past this is not cover art. */
const MAX_ARTWORK_BYTES = 10 * 1024 * 1024;
/**
 * Jellyfin item ids and Plex ratingKeys are alphanumeric tokens — validating
 * the character set keeps stored ids from carrying path or query material
 * into the upstream URL.
 */
const SAFE_ITEM_ID = /^[A-Za-z0-9_-]+$/;

export function createMediaItemArtworkService(
  deps: MediaItemArtworkServiceDeps,
): MediaItemArtworkService {
  const fetchImpl: ArtworkFetch = deps.fetchImpl ?? globalThis.fetch;

  return {
    async getArtwork(mediaItemId, artwork) {
      const row = await deps.store.getArtworkItem(mediaItemId);
      if (row === null) {
        throw new MediaServerError(404, 'not_found');
      }
      const imageKey = artwork.type === 'primary' ? row.thumbKey : row.backdropKey;
      // For the Jellyfin backdrop variant a null key means "unknown", not
      // "none" (the row may predate the column): the item's own 404 is the
      // authoritative no_artwork answer and is mapped below. Plex needs the
      // stored key, because it is the image's address.
      if (imageKey === null && (artwork.type === 'primary' || row.serverType !== 'jellyfin')) {
        throw new MediaServerError(404, 'no_artwork');
      }
      if (!deps.credentialKey) {
        throw new MediaServerError(503, 'credential_key_required');
      }
      if (row.credential === null) {
        throw new MediaServerError(400, 'credential_required');
      }
      const token = decryptSecret(deps.credentialKey, row.credential);
      const target = artworkTarget(row, token, artwork);

      let res: ArtworkFetchResponse;
      try {
        res = await fetchImpl(target.url, {
          headers: target.headers,
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
      } catch (error) {
        throw new MediaServerError(
          502,
          error instanceof Error && error.name === 'TimeoutError'
            ? 'upstream_timeout'
            : 'upstream_unreachable',
        );
      }
      // Jellyfin answers 404 for "no image on this item" — the same
      // no_artwork code the local thumb-key check uses.
      if (res.status === 404) {
        throw new MediaServerError(404, 'no_artwork');
      }
      if (res.status < 200 || res.status >= 300) {
        throw new MediaServerError(502, 'upstream_error');
      }
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!contentType.startsWith('image/')) {
        throw new MediaServerError(502, 'unexpected_content_type');
      }
      const declaredLength = Number(res.headers.get('content-length') ?? '');
      if (Number.isFinite(declaredLength) && declaredLength > MAX_ARTWORK_BYTES) {
        throw new MediaServerError(502, 'artwork_too_large');
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.byteLength > MAX_ARTWORK_BYTES) {
        throw new MediaServerError(502, 'artwork_too_large');
      }
      return { contentType, bytes };
    },
  };
}

/**
 * The upstream image request for one item. Jellyfin serves every item's
 * images at a fixed endpoint; Plex stores the image location on the item
 * itself (the synced thumb/art attribute), which is absolute, server-
 * relative, or a ":/"-prefixed pseudo-path — anything else is not fetchable
 * and reports no_artwork rather than guessing.
 *
 * An absolute thumb URL comes from the media server itself, so it could
 * point the proxy at any host: the token is sent only to the host that
 * issued it (issue #53 review finding C3). A cross-host target is fetched
 * anonymously — it cannot be a server-local image, which needs no token.
 *
 * Plex image locations on the server itself go through the photo transcoder
 * (#586 review): `/photo/:/transcode` scales the picture to the requested
 * width, so a page of tiles never pulls full-size originals — and originals
 * over the 10 MB cap still fail the whole tile. Remote (absolute) URLs are
 * fetched as-is: the transcoder only resizes images the server stores.
 */
function artworkTarget(
  row: ArtworkItemRow,
  token: string,
  artwork: { type: 'primary' | 'backdrop'; width: number },
): { url: string; headers: Record<string, string> } {
  if (row.serverType === 'jellyfin') {
    // A Jellyfin episode's stored backdrop is its parent's (#586 review):
    // the show's picture hangs on ParentBackdropItemId, which the walker
    // records in details — the episode's own Images/Backdrop would 404.
    const jellyfinItemId =
      artwork.type === 'backdrop' &&
      row.parentBackdropItemId !== null &&
      SAFE_ITEM_ID.test(row.parentBackdropItemId)
        ? row.parentBackdropItemId
        : row.externalId;
    if (!SAFE_ITEM_ID.test(jellyfinItemId)) {
      throw new MediaServerError(404, 'no_artwork');
    }
    const imageType = artwork.type === 'primary' ? 'Primary' : 'Backdrop';
    return {
      url: `${row.serverUrl}/Items/${jellyfinItemId}/Images/${imageType}?maxWidth=${artwork.width}`,
      headers: jellyfinAuthHeaders(token),
    };
  }
  // Plex keeps the image location on the item itself; the backdrop variant
  // reads the art attribute instead of the thumb attribute.
  const imageKey = (artwork.type === 'primary' ? row.thumbKey : row.backdropKey) ?? '';
  let url: string;
  let headers: Record<string, string>;
  if (/^https?:\/\//i.test(imageKey)) {
    url = imageKey;
    let sameHost: boolean;
    try {
      sameHost = new URL(url).host === new URL(row.serverUrl).host;
    } catch {
      // Absolute-looking but unparseable (e.g. "http://") — not fetchable.
      throw new MediaServerError(404, 'no_artwork');
    }
    headers = sameHost ? { 'X-Plex-Token': token } : {};
  } else if (imageKey.startsWith('/') || imageKey.startsWith(':')) {
    // Server-local paths ride the photo transcoder (#586 review). The same
    // width sizes both box dimensions — Plex fits the picture inside it,
    // keeping the aspect ratio. The ":/"-prefixed form keeps its leading
    // slash exactly as the direct fetch spelled it.
    const localPath = imageKey.startsWith(':') ? `/${imageKey}` : imageKey;
    url =
      `${row.serverUrl}/photo/:/transcode?width=${artwork.width}&height=${artwork.width}` +
      `&url=${encodeURIComponent(localPath)}`;
    headers = { 'X-Plex-Token': token };
  } else {
    throw new MediaServerError(404, 'no_artwork');
  }
  return { url, headers };
}

const ARTWORK_PARAM = z.object({ mediaItemId: z.string().uuid() });

// The width allow-list (#586): only the sizes the serving layer builds
// URLs for, so a caller cannot ask the proxy to fetch arbitrary widths.
const ARTWORK_QUERY = z.object({
  type: z.enum(['primary', 'backdrop']).default('primary'),
  width: z.coerce
    .number()
    .int()
    .pipe(z.union(ARTWORK_WIDTHS.map((width) => z.literal(width))))
    .default(600),
});

export interface MediaItemArtworkRouteDeps {
  service: MediaItemArtworkService;
}

/**
 * GET /items/:mediaItemId/artwork under /api/v1/media-servers — the single
 * user-scoped route on that prefix (the rest stays admin-only). The browser
 * loads it as an <img src>: same-origin, so the session cookie rides along.
 * `type=backdrop` serves the item's wide backdrop image (#586) with the
 * same access and error rules as the primary image; `width` picks the
 * allow-listed size, defaulting to the legacy primary width.
 */
export function mediaItemArtworkRoutes(deps: MediaItemArtworkRouteDeps): Router {
  const router = Router();

  router.get('/items/:mediaItemId/artwork', async (req: Request, res: Response, next: NextFunction) => {
    const parsed = ARTWORK_PARAM.safeParse(req.params);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const query = ARTWORK_QUERY.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    try {
      const artwork = await deps.service.getArtwork(parsed.data.mediaItemId, query.data);
      res
        .status(200)
        .set('Content-Type', artwork.contentType)
        // Art changes with library scans, not per request; a short private
        // cache keeps grid re-renders from re-fetching every thumbnail.
        .set('Cache-Control', 'private, max-age=300')
        .send(artwork.bytes);
    } catch (error) {
      if (error instanceof MediaServerError) {
        res.status(error.status).json({ error: error.code });
        return;
      }
      next(error);
    }
  });

  return router;
}