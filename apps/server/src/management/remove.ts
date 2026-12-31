import { and, eq, gte, inArray, isNotNull, or } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { ManagementError } from './service.js';

/** What the removal of a title shares: movies and series (#521), albums and books (#616). */

export type RemovalOutcome =
  | 'removed'
  | 'not_found'
  /** The next scan would create the title again, and Mediarr deletes no media. */
  | 'has_file'
  /** The grab goes with the title, and the finished download would match nothing. */
  | 'download_running';

export type Transaction = Parameters<Parameters<MediarrDb['transaction']>[0]>[0];

/** Removes a title by id; a refusal becomes its static code. */
export function removeTitle(
  notFound: string,
  remove: (id: string) => Promise<RemovalOutcome>,
): (id: string) => Promise<void> {
  return async (id) => {
    const outcome = await remove(id);
    if (outcome === 'not_found') throw new ManagementError(404, notFound);
    if (outcome !== 'removed') throw new ManagementError(409, outcome);
  };
}

/**
 * How long a grab without a torrent id holds off a removal. qBittorrent gives
 * no id for a .torrent link; the import sweep, every five minutes, finds the
 * torrent by its name. Once it had many chances, there is no such torrent, or
 * none that Mediarr can recognize. The grab itself stays `sent` for 30 days,
 * which would lock a title whose download was deleted at once.
 */
export const UNLINKED_GRAB_MS = 60 * 60 * 1000;

/** Whether the download client still has a download for the title. */
export async function isDownloading(
  tx: Transaction,
  [scope, id]: readonly ['movieId' | 'seriesId' | 'albumId' | 'bookId', string],
  now = new Date(),
): Promise<boolean> {
  const grabs = schema.downloadGrabs;
  const [running] = await tx
    .select({ id: grabs.id })
    .from(grabs)
    .where(
      and(
        eq(grabs.status, 'sent'),
        or(
          isNotNull(grabs.torrentId),
          gte(grabs.createdAt, new Date(now.getTime() - UNLINKED_GRAB_MS)),
        ),
        eq(grabs[scope], id),
      ),
    )
    .limit(1);
  return running !== undefined;
}

/**
 * Lets files that are gone from the disk be identified again if they come
 * back: the scanner leaves an identified file alone, and the title that these
 * were identified as is going away.
 */
export async function forgetIdentification(
  tx: Transaction,
  fileIds: readonly (string | null)[],
): Promise<void> {
  const ids = [...new Set(fileIds.filter((id) => id !== null))];
  if (ids.length === 0) return;
  await tx
    .update(schema.libraryFiles)
    .set({ state: 'new', reason: null, candidates: null, titleId: null, choice: null })
    .where(and(inArray(schema.libraryFiles.id, ids), eq(schema.libraryFiles.state, 'identified')));
}
