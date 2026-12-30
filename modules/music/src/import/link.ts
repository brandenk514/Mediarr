import { parseMusicQuality } from './filename.js';
import type { MusicAlbumRow, MusicImportStore } from './store.js';

/**
 * Links a file an import placed to its track row (#639) — the import-time
 * counterpart of the engine's album match: the same certainty rules on the
 * same inputs, minus the create. An artist or album is never born here;
 * identification from a file's name and tags (#640-#643) is what settles
 * names the library does not track yet, and #645 is where they surface.
 *
 * The album the GRAB recorded outranks the title parse, exactly like the
 * placement (#280): the id only rides when the scope lookup proved the row
 * exists. Without it, the engine's rules apply — a lone title match stands
 * unless its year disagrees with the release's (#276), several are broken
 * by the known year, and a tie that survives stays unmatched, never a coin
 * flip.
 *
 * The track carries the file, the album carries the date (#638): the first
 * link dates the album, and a later file never re-dates it. The quality
 * grades from the RELEASE name's extension — the placed name renders the
 * same extension, and the release name is the client's own.
 */

export interface ImportedMusicFileLink {
  /** The library_files row of the placed file. */
  libraryFileId: string;
  /** The placed path inside the root folder. */
  filePath: string;
  /** The client-reported release path — the quality source. */
  releasePath: string;
  /** The artist attribution parsed from the release path (#280). */
  artist: string;
  /** The album attribution parsed from it. */
  album: string;
  /** The album year the name or the grab scope carries; null when neither does. */
  albumYear: number | null;
  /** From a per-disc folder of the release; null when it has none. */
  discNumber: number | null;
  trackNumber: number | null;
  title: string | null;
  /** The album the grab recorded (#280), when the scope lookup proved it. */
  albumId: string | null;
}

/** Whether both sides carry the value and disagree; a missing one proves nothing. */
function conflicts(a: number | null, b: number | null): boolean {
  return a !== null && b !== null && a !== b;
}

/**
 * The engine's album rules (#276) without the create. A lone match is not
 * proof of identity when both sides carry a year and they disagree — an
 * edition of another year is another album. Several matches under one
 * artist share the title by design; the known year breaks the tie or the
 * file stays unmatched.
 *
 * Exported for the identification rules (#642), which resolve a file's
 * album by the same rules the import engine uses.
 */
export function resolveByTitle(candidates: MusicAlbumRow[], year: number | null): string | null {
  if (candidates.length === 1) {
    const candidate = candidates[0] ?? null;
    if (candidate !== null && !conflicts(year, candidate.year)) {
      return candidate.id;
    }
    return null;
  }
  if (candidates.length > 1) {
    const withYear = year === null ? [] : candidates.filter((row) => row.year === year);
    if (withYear.length === 1) {
      return withYear[0]?.id ?? null;
    }
  }
  return null;
}

export async function linkImportedMusicFile(
  store: MusicImportStore,
  link: ImportedMusicFileLink,
): Promise<boolean> {
  let albumId = link.albumId;
  if (albumId === null) {
    const artist = await store.findArtistByName(link.artist);
    if (artist === null) {
      return false;
    }
    const resolved = resolveByTitle(await store.findAlbumsByTitle(artist.id, link.album), link.albumYear);
    if (resolved === null) {
      return false;
    }
    albumId = resolved;
  }
  await store.linkTrackFile({
    albumId,
    // The schema's disc default, like the engine's fallback (#160).
    discNumber: link.discNumber ?? 1,
    trackNumber: link.trackNumber,
    title: link.title,
    quality: parseMusicQuality(link.releasePath),
    libraryFileId: link.libraryFileId,
    filePath: link.filePath,
  });
  // Set-when-null: repairs an album a cleared date left, re-runs are no-ops.
  await store.setAlbumAddedDate(albumId, new Date());
  return true;
}