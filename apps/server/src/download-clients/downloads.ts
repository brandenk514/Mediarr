import { and, eq, inArray, or } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { ClientDownloadDto, TorrentDto } from '@mediarr/shared';
import { classifyCategory } from '../download-import/categories.js';
import { resolveTorrentId } from '../download-import/sent-grabs.js';

/** A grab as far as it can say which torrent it started. */
export interface DownloadGrab {
  id: string;
  title: string;
  moduleId: ClientDownloadDto['moduleId'];
  /** Null until the import sweep finds the torrent of a grab that had no magnet. */
  torrentId: string | null;
  createdAt: Date;
}

export interface DownloadGrabLookup {
  /** The grabs of a client that can have started one of these torrents. */
  forTorrents(clientId: string, torrents: readonly TorrentDto[]): Promise<DownloadGrab[]>;
}

export function createDownloadGrabLookup(db: MediarrDb): DownloadGrabLookup {
  const grabs = schema.downloadGrabs;
  return {
    async forTorrents(clientId, torrents) {
      if (torrents.length === 0) return [];
      const ids = torrents.flatMap(({ id, infoHashV1 }) =>
        infoHashV1 === undefined ? [id] : [id, infoHashV1],
      );
      return db
        .select({
          id: grabs.id,
          title: grabs.title,
          moduleId: grabs.moduleId,
          torrentId: grabs.torrentId,
          createdAt: grabs.createdAt,
        })
        .from(grabs)
        .where(
          and(
            eq(grabs.clientId, clientId),
            or(inArray(grabs.torrentId, ids), eq(grabs.status, 'sent')),
          ),
        );
    },
  };
}

/**
 * Adds what Mediarr knows to a client's torrents (#600): the kind of media,
 * and whether Mediarr started them. A grab without a torrent id counts by its
 * name, by the rule of the import sweep, which would otherwise leave a new
 * download marked as somebody else's for a few minutes.
 */
export function describeDownloads(
  torrents: readonly TorrentDto[],
  grabs: readonly DownloadGrab[],
  now = new Date(),
): ClientDownloadDto[] {
  const named = new Set(grabs.flatMap(({ torrentId }) => torrentId ?? []));
  const started = new Map(
    grabs.map((grab) => [resolveTorrentId(grab, torrents, named, now), grab.moduleId]),
  );
  return torrents.map((torrent) => {
    const category = classifyCategory(torrent.category);
    return {
      ...torrent,
      // The import goes by the category, so it comes first here too.
      moduleId:
        category.kind === 'module' ? category.moduleId : (started.get(torrent.id) ?? null),
      startedByMediarr: started.has(torrent.id),
    };
  });
}
