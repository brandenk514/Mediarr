import { parseQuality } from './filename.js';
import type { TvImportStore } from './store.js';

/**
 * Links a file an import placed to its episode rows (#639) — the
 * import-time counterpart of the engine's series match: the same
 * certainty rules, minus the create. A series is never born here;
 * identification from a file's name and tags (#640-#643) is what settles
 * titles the library does not track yet, and #645 is where they surface.
 *
 * One file can hold several episodes ("02E03E04", season-pack leftovers):
 * the engine writes one row per number for those (#285), and so does the
 * link — every number the file holds points at the same file.
 *
 * The quality grades from the RELEASE name — the client-reported path —
 * because the placed name renders without quality tokens (the naming
 * formats have no placeholders for them). The release name is the only
 * moment those tokens exist.
 */

export interface ImportedEpisodeFileLink {
  /** The library_files row of the placed file. */
  libraryFileId: string;
  /** The placed path inside the root folder. */
  filePath: string;
  /** The client-reported release path — attribution and quality source. */
  releasePath: string;
  /** The grabbed release's title: grades the file when its own name doesn't (#595). */
  releaseTitle?: string | null;
  /** The series title attribution parsed from the release name (#32). */
  seriesTitle: string;
  seasonNumber: number;
  /** Every episode number the file holds; a single-episode file has one. */
  episodes: number[];
  /** The series the grab recorded (#29), when the download was grabbed for one. */
  seriesId: string | null;
}

export async function linkImportedEpisodeFile(
  store: TvImportStore,
  link: ImportedEpisodeFileLink,
): Promise<boolean> {
  // The grab's series outranks the title parse: it was recorded when the
  // download was pushed, and its row exists (the link is set-null). A
  // title lookup identifies a file only while exactly one series holds the
  // title (#639 review): two series sharing a title are the user's to tell
  // apart, and a first-wins guess would mark the file identified while it
  // is not certain — movies and albums already leave those unidentified.
  // #640-#643 re-check what a file names.
  let seriesId = link.seriesId;
  if (seriesId === null) {
    const matches = await store.listSeriesByTitle(link.seriesTitle);
    seriesId = matches.length === 1 ? (matches[0]?.id ?? null) : null;
  }
  if (seriesId === null) {
    return false;
  }
  // A season is structural like an episode: the engine creates it on sync,
  // and the file needs its parent to land under.
  const season =
    (await store.findSeason(seriesId, link.seasonNumber)) ??
    (await store.createSeason(seriesId, link.seasonNumber));
  const quality = parseQuality(link.releasePath) ?? parseQuality(link.releaseTitle ?? '');
  for (const episode of link.episodes) {
    await store.linkEpisodeFile({
      seasonId: season.id,
      episodeNumber: String(episode),
      filePath: link.filePath,
      quality,
      libraryFileId: link.libraryFileId,
      addedAt: new Date(),
    });
  }
  return true;
}