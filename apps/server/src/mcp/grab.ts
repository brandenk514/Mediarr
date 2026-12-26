/**
 * The grab service (issue #504): the acquisition half of the MCP tool loop
 * — search_releases finds the release, grab_release pushes it.
 *
 * Reuse, not reimplementation (#220's discipline): the grabs run through
 * the four per-module GrabService instances the REST grab routes mount —
 * setup/mcp.ts builds them with the same createModuleGrabs factory and the
 * same scope-existence checks the module setups pass — so the grabbable-
 * link rule, the scope/root-folder/client validation, the acquisition
 * defaults, the failed-grab cooldown and the #252 detail-page resolution
 * are all the REST path's, untouched. The MCP layer adds only the handoff:
 * resolve the search_releases handle back into the release snapshot,
 * rebuild the module's grab request (validated against the module's own
 * request schema, like the REST route validates its body), and map the
 * recorded row to the safe DTO — downloadUrl and guid never reach tool
 * output.
 *
 * Defaults-only inputs (owner-approved, #504, mirroring D1's decision): no
 * clientId/rootFolderId overrides — the module's acquisition default client
 * decides, and the import sweep resolves placement.
 */
import type { z } from 'zod';
import {
  BOOK_GRAB_REQUEST,
  MOVIE_GRAB_REQUEST,
  MUSIC_GRAB_REQUEST,
  TV_GRAB_REQUEST,
  type GrabStatus,
  type IndexerRelease,
} from '@mediarr/shared';
import type { DownloadGrabRowWithClient } from '../grabs/store.js';
import { GrabError, type GrabModule, type GrabService } from '../grabs/service.js';
import { resolveReleaseHandle, type ReleaseHandleStore } from './release-handle.js';

/**
 * The handoff's own static error: a handle that resolves to nothing the
 * caller may grab — expired, never minted, corrupt, or another user's. One
 * code for all of them, so the answer carries no existence oracle.
 */
export class McpGrabError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'McpGrabError';
  }
}

/** The reason code an unresolvable handle answers (#504). */
export const RELEASE_EXPIRED = 'release_expired';

/**
 * The grab outcome as the tool answers it: MCP_GRAB_RESPONSE's fields —
 * the REST grab DTO minus downloadUrl and guid. `reason` stays the row's
 * loose text; the tool's DTO parse enforces the static vocabulary.
 */
export interface McpGrabOutcome {
  module: GrabModule;
  id: string;
  title: string;
  size: number | null;
  seeders: number | null;
  category: number | null;
  clientId: string;
  clientName: string;
  torrentId: string | null;
  status: GrabStatus;
  reason: string | null;
  createdAt: string;
}

export interface McpGrabServiceDeps {
  /** The four per-module grab services the REST routes mount. */
  grabs: Record<GrabModule, GrabService>;
  releaseHandles: ReleaseHandleStore;
}

export interface McpGrabService {
  /**
   * Grabs the release the handle carries for the tracked entity. A handle
   * that resolves to nothing the caller may use throws McpGrabError
   * release_expired; the grab services' own static errors (GrabError,
   * DownloadClientError) ride the throw, as the REST routes' mapper
   * expects.
   */
  grab(module: GrabModule, id: string, handle: string, userId: string): Promise<McpGrabOutcome>;
}

/**
 * Validates the rebuilt request, answering the REST route's invalid_request
 * on a mismatch. A real release can fail here: the grab request bounds its
 * strings (a guid at 500 characters), the indexer feeds do not.
 */
function parseRequest<T>(schema: z.ZodType<T>, request: unknown): T {
  const parsed = schema.safeParse(request);
  if (!parsed.success) {
    throw new GrabError(400, 'invalid_request');
  }
  return parsed.data;
}

function toOutcome(
  module: GrabModule,
  id: string,
  row: DownloadGrabRowWithClient,
): McpGrabOutcome {
  return {
    module,
    id,
    title: row.title,
    size: row.size,
    seeders: row.seeders,
    category: row.category,
    clientId: row.clientId,
    clientName: row.clientName,
    torrentId: row.torrentId,
    status: row.status,
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
  };
}

export function createMcpGrabService(deps: McpGrabServiceDeps): McpGrabService {
  return {
    async grab(module, id, handle, userId) {
      const entry = await resolveReleaseHandle(deps.releaseHandles, handle);
      // Expired, unknown, corrupt, or another user's handle: the same
      // answer — the agent re-runs search_releases (#504).
      if (entry === null || entry.userId !== userId) {
        throw new McpGrabError(RELEASE_EXPIRED);
      }
      const release: IndexerRelease = entry.release;
      // The snapshot becomes the module's grab request, validated against
      // the module's own schema exactly as the REST route validates its body.
      const snapshot = {
        title: release.title,
        downloadUrl: release.downloadUrl,
        guid: release.guid,
        size: release.size,
        seeders: release.seeders,
        category: release.category,
      };
      switch (module) {
        case 'tv':
          return toOutcome(
            'tv',
            id,
            await deps.grabs.tv.grab(parseRequest(TV_GRAB_REQUEST, { ...snapshot, seriesId: id })),
          );
        case 'movies':
          return toOutcome(
            'movies',
            id,
            await deps.grabs.movies.grab(parseRequest(MOVIE_GRAB_REQUEST, { ...snapshot, movieId: id })),
          );
        case 'music':
          return toOutcome(
            'music',
            id,
            await deps.grabs.music.grab(parseRequest(MUSIC_GRAB_REQUEST, { ...snapshot, albumId: id })),
          );
        case 'books':
          return toOutcome(
            'books',
            id,
            await deps.grabs.books.grab(parseRequest(BOOK_GRAB_REQUEST, { ...snapshot, bookId: id })),
          );
      }
    },
  };
}