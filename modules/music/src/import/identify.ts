import {
  foldTitle,
  type LibraryFileCandidates,
  type LibraryFileReason,
} from '@mediarr/shared';
import {
  discFolderNumber,
  musicFolderKey,
  parseMusicQuality,
  parseMusicTrackPath,
} from './filename.js';
import type { MusicIdentifyStore } from './identify-store.js';
import { resolveByTitle } from './link.js';
import type { MusicAlbumRow } from './store.js';

/**
 * The identification rules for music files (M25, issue #642): what the
 * library-identify job asks of a file that has no track pointing at it
 * yet. The rules read the file's own facts — the tags the probe read and
 * the folder structure the scanner saw — and settle it against the library
 * the import engine built, with the engine's own certainty rules
 * (#276/#642): an already-linked file is step 1, a tracked row a file's
 * claims match is step 2, and a file with nothing to go on is recorded
 * unidentified for #645's person to choose.
 *
 * **No provider on the resolution path.** A first scan of 50,000 tracks
 * fills the library from tags alone and never waits on MusicBrainz: the
 * ids the tags carry (release group, artist) are used as identity
 * directly — found or created with them — and the ids the tags lack
 * follow in the metadata refresh's release-group backfill sweep, which
 * searches by artist and title once per album. That is what makes the
 * slice's two promises one design: the library fills from tags, and ids
 * follow afterward.
 *
 * The folder rule: the files of one folder, along with its disc subfolders,
 * are one album unless the tags clearly say otherwise. A per-run memory —
 * the TV identifier's pattern (#641) — remembers each album folder's
 * resolved album, keyed by the folder with any trailing disc folder
 * stripped, so "Artist/Album/Disc 1" and "Artist/Album/Disc 2" are one
 * unit. The memory supplies the album identity to files that lack their
 * own album claim; a file whose tags claim a different album resolves on
 * its own claim, and the memory keeps the folder's first resolution.
 *
 * Compilations go under "Various Artists" rather than one artist per
 * track: the compilation tag or an album-artist that reads like the name
 * attributes the album to a find-or-create "Various Artists" — the
 * compilation signal wins over any MusicBrainz id the tags carry, and the
 * per-track artist lives in the tags alone (no slot persists it, like the
 * books module's language facts). Recording- and release-level MusicBrainz
 * ids are read but not persisted: the schema has no slot for them, and a
 * column for them is a database change #621 gates.
 */

/**
 * What a file's tags say about it (M25, issue #642) — the fields the rules
 * read, mapped from the server's probe result by the music reader. Null
 * where the file carries no such tag; the rules fill every gap from the
 * path ("tags first, the path fills what's missing").
 */
export interface MusicFileTags {
  title: string | null;
  artist: string | null;
  album: string | null;
  albumArtist: string | null;
  /** As written: a year, or a full date. The rules read the leading year. */
  date: string | null;
  track: number | null;
  disc: number | null;
  compilation: boolean;
  musicBrainz: {
    releaseGroup: string | null;
    /** The track artists' ids, in tag order. */
    artists: string[];
    /** The album artists' ids, in tag order; the first is the album's identity. */
    albumArtists: string[];
  };
}

/** One file the job hands the rules, as the movies and books evidence carry it. */
export interface MusicFileEvidence {
  fileId: string;
  /** The path inside the root folder — what the folder rules parse. */
  filePath: string;
  /** The root folder's path plus the file's — the row's file path convention. */
  absolutePath: string;
  /** The tags the probe read; null when the file has none or none could be read. */
  tags: MusicFileTags | null;
}

/**
 * What became of one file. There is no `waiting`: the rules call no
 * provider, so a file either settles or is recorded with its candidates —
 * a read that could not run now throws in the reader, and the job holds
 * the file for the next run, the way the book reader's does (#687 review).
 */
export type MusicIdentifyOutcome =
  | { outcome: 'linked'; albumId: string; created: boolean }
  | {
      outcome: 'unidentified';
      reason: Extract<LibraryFileReason, 'no_clear_match'>;
      candidates: LibraryFileCandidates;
    };

export interface MusicIdentifyDeps {
  store: MusicIdentifyStore;
  /** The clock the album's add date is stamped with; tests pin it. */
  now?: () => Date;
}

/** The guesses of one file stay a bounded handful (#645's list, not a dump). */
const MAX_CANDIDATES = 5;

/** The artist compilations are attributed to (#642). */
const VARIOUS_ARTISTS = 'Various Artists';

/** The folded form the album-artist comparison matches against. */
const FOLDED_VARIOUS_ARTISTS = foldTitle(VARIOUS_ARTISTS);

/** What the rules settled a file's album to, for the folder's memory. */
interface AlbumMemory {
  albumId: string;
  foldedTitle: string;
}

function firstText(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') {
      return value;
    }
  }
  return null;
}

/** The leading year of a tag date ("1997" or "1997-06-03"), or null. */
function parseYear(date: string | null): number | null {
  if (date === null) {
    return null;
  }
  const match = /^(\d{4})/.exec(date.trim());
  return match === null ? null : Number(match[1]);
}

/**
 * The album folder a file belongs to: its directory, minus a trailing disc
 * folder, so the files of one album's disc subfolders share one unit — the
 * parser skips a disc folder under the same depth rule (#642).
 */
function albumFolderOf(filePath: string): string {
  const folder = musicFolderKey(filePath);
  if (folder === '') {
    return '';
  }
  const segments = folder.split('/');
  const last = segments[segments.length - 1] ?? '';
  if (segments.length > 2 && discFolderNumber(last) !== null) {
    segments.pop();
  }
  return segments.join('/');
}

/** What a file's tags and path together claim about its album, artist and track. */
interface MusicIdentity {
  album: string | null;
  artistName: string | null;
  artistMbid: string | null;
  title: string | null;
  year: number | null;
  track: number | null;
  disc: number | null;
  compilation: boolean;
  releaseGroupId: string | null;
}

/**
 * The merged claims: tags first, the path fills whatever they miss. The
 * path parse is the module's own (#32/#280 rules — the same one the import
 * engine attributes with), so a file the engine placed and a file the
 * scanner found are read the same way.
 */
function readIdentity(evidence: MusicFileEvidence): MusicIdentity {
  const tags = evidence.tags;
  const path = parseMusicTrackPath(evidence.filePath);
  return {
    album: firstText(tags?.album, path.album),
    // The album artist is the album's identity; the track artist fills only
    // a single-artist file that carries no album-artist tag.
    artistName: firstText(tags?.albumArtist, tags?.artist, path.artist),
    // The album artists' id leads — it is the album's identity, not the
    // track's.
    artistMbid: tags?.musicBrainz.albumArtists[0] ?? tags?.musicBrainz.artists[0] ?? null,
    title: firstText(tags?.title, path.title),
    year: parseYear(tags?.date ?? null) ?? path.albumYear,
    track: tags?.track ?? path.trackNumber,
    disc: tags?.disc ?? path.discNumber,
    // The compilation signal, or an album-artist that reads like the name.
    compilation:
      tags?.compilation === true ||
      foldTitle(tags?.albumArtist ?? '') === FOLDED_VARIOUS_ARTISTS,
    releaseGroupId: tags?.musicBrainz.releaseGroup ?? null,
  };
}

/** The guesses an ambiguous tracked match leaves for #645's person (#642). */
function trackedCandidates(rows: readonly MusicAlbumRow[]): LibraryFileCandidates {
  return rows.slice(0, MAX_CANDIDATES).map((row) => ({
    tmdbId: null,
    movieId: null,
    albumId: row.id,
    title: row.title,
    year: row.year,
  }));
}

type AlbumSettlement =
  | { kind: 'settled'; albumId: string; created: boolean }
  | { kind: 'ambiguous'; rows: MusicAlbumRow[] };

/**
 * The artist a file's album belongs to (#642), in the order the identity
 * rules rank it:
 *
 * - A compilation goes under "Various Artists" — the compilation signal
 *   wins over any MusicBrainz id the tags carry (an id on a compilation is
 *   the VA placeholder's, or the track artist's; neither is the album's).
 * - An album-artist id is identity: the artist that carries it is the
 *   file's artist, found or created with it. A name the library spells
 *   differently still finds its row, and the id rides on it (set-when-null
 *   backfill); an id no row holds yet births the row with it.
 * - A name alone finds its row — exact, or the placed form a path-safe
 *   match reads ("AC DC" for "AC/DC") — or births the row.
 *
 * Null when there is no name to find or create by: a file with an id but no
 * name anywhere is recorded unidentified, never guessed into a new artist.
 */
async function resolveArtist(
  store: MusicIdentifyStore,
  identity: MusicIdentity,
): Promise<{ id: string } | null> {
  if (identity.compilation) {
    const va = await store.findArtistByName(VARIOUS_ARTISTS);
    return va ?? store.createArtist({ name: VARIOUS_ARTISTS, artistMbid: null });
  }
  if (identity.artistMbid !== null) {
    const byMbid = await store.findArtistByMbid(identity.artistMbid);
    if (byMbid !== null) {
      return byMbid;
    }
    if (identity.artistName === null) {
      return null;
    }
    const byName = await store.findArtistByName(identity.artistName);
    if (byName !== null) {
      await store.backfillArtistMbid(byName.id, identity.artistMbid);
      return byName;
    }
    return store.createArtist({ name: identity.artistName, artistMbid: identity.artistMbid });
  }
  if (identity.artistName === null) {
    return null;
  }
  const byName = await store.findArtistByName(identity.artistName);
  return byName ?? store.createArtist({ name: identity.artistName, artistMbid: null });
}

/**
 * The album a file's artist claims (#642), by the engine's rules (#276):
 * the release-group id the tags carry is identity — the album that holds it
 * is the file's album, found or born with it. Before any create, the rows
 * already tracked are looked up (the books rule, #643): a second folder of
 * the same album finds the row the first folder's files created instead of
 * duplicating it, and a tracked row that lacks the tag's id yet is the
 * match gets the id backfilled (set-when-null). Several title-equal rows
 * under one artist are the engine's own tie — the known year breaks it, a
 * tie that survives is ambiguity the file is recorded with, and #645's
 * person chooses; it is never created alongside.
 *
 * The album claim arrives as its own parameter: the caller has settled it
 * (the rules' step 3), and the function never creates an album for a file
 * without one.
 */
async function resolveAlbum(
  store: MusicIdentifyStore,
  artistId: string,
  album: string,
  identity: MusicIdentity,
): Promise<AlbumSettlement> {
  if (identity.releaseGroupId !== null) {
    const byGroup = await store.findAlbumByReleaseGroupId(identity.releaseGroupId);
    if (byGroup !== null) {
      return { kind: 'settled', albumId: byGroup.id, created: false };
    }
    // Look before creating: a tracked album of the same artist and title
    // without the id yet is this album, and the tag's id rides the row
    // that was already there.
    const matches = await store.findAlbumsByTitle(artistId, album);
    const resolved = resolveByTitle(matches, identity.year);
    if (resolved !== null) {
      await store.backfillAlbumReleaseGroupId(resolved, identity.releaseGroupId);
      return { kind: 'settled', albumId: resolved, created: false };
    }
    if (matches.length > 1) {
      return { kind: 'ambiguous', rows: matches };
    }
    const created = await store.createAlbum({
      artistId,
      title: album,
      year: identity.year,
      releaseGroupId: identity.releaseGroupId,
    });
    return { kind: 'settled', albumId: created.id, created: true };
  }
  const matches = await store.findAlbumsByTitle(artistId, album);
  const resolved = resolveByTitle(matches, identity.year);
  if (resolved !== null) {
    return { kind: 'settled', albumId: resolved, created: false };
  }
  if (matches.length > 1) {
    return { kind: 'ambiguous', rows: matches };
  }
  const created = await store.createAlbum({
    artistId,
    title: album,
    year: identity.year,
    releaseGroupId: null,
  });
  return { kind: 'settled', albumId: created.id, created: true };
}

/**
 * The music identifier (#642), made per run: it remembers each album
 * folder's resolved album, the way the TV identifier remembers each folder's
 * series (#641), so one album's files settle once per run — the second file
 * of an album folder links without re-resolving, and the disc subfolders of
 * one album are one unit. The memory holds the folder's first resolution:
 * a file whose tags claim a different album resolves on its own claim and
 * leaves the memory alone ("unless the tags clearly say otherwise" is a
 * per-file rule, not a re-resolve).
 */
export function createMusicIdentifier(
  deps: MusicIdentifyDeps,
): (evidence: MusicFileEvidence) => Promise<MusicIdentifyOutcome> {
  const resolvedFolders = new Map<string, AlbumMemory>();
  const now = deps.now ?? (() => new Date());
  return (evidence) => identifyFile(evidence);

  async function identifyFile(evidence: MusicFileEvidence): Promise<MusicIdentifyOutcome> {
    const { store } = deps;
    // 1. A file already linked is step 1 (#642): the track row it points at
    // answers, and a sync-written row the path matches takes the file link —
    // the sync's attribution outranks a guess (the books rule, #643).
    const rows = await store.tracksOfFile({
      libraryFileId: evidence.fileId,
      absolutePath: evidence.absolutePath,
    });
    const linked = rows.find((row) => row.libraryFileId === evidence.fileId);
    if (linked !== undefined) {
      return { outcome: 'linked', albumId: linked.albumId, created: false };
    }
    const byPath = rows.find(
      (row) => row.libraryFileId === null && row.filePath === evidence.absolutePath,
    );
    if (byPath !== undefined) {
      const adopted = await store.adoptTrackFile({
        trackId: byPath.id,
        libraryFileId: evidence.fileId,
      });
      if (!adopted) {
        // The row gained a link meanwhile — another run's answer stands.
        throw new Error('The track was linked to another file meanwhile');
      }
      return { outcome: 'linked', albumId: byPath.albumId, created: false };
    }

    const identity = readIdentity(evidence);
    const folder = albumFolderOf(evidence.filePath);

    // 2. The folder's album, when this run already settled it: a file that
    // carries no album claim of its own inherits the unit's album — the
    // files of one folder are one album — and a file whose claim reads like
    // it links straight to it. A claim the memory contradicts resolves on
    // its own below ("unless the tags clearly say otherwise").
    const memory = folder === '' ? undefined : resolvedFolders.get(folder);
    if (
      memory !== undefined &&
      (identity.album === null || foldTitle(identity.album) === memory.foldedTitle)
    ) {
      return settleLink(evidence, memory.albumId, false, identity);
    }

    // 3. No album claim anywhere and no settled unit: nothing to go on —
    // recorded unidentified with no guesses, the way a nameless file is (#642).
    if (identity.album === null) {
      return { outcome: 'unidentified', reason: 'no_clear_match', candidates: [] };
    }

    // 4. The artist (#642): compilations under Various Artists, an id
    // before a name, a name before a create.
    const artist = await resolveArtist(store, identity);
    if (artist === null) {
      return { outcome: 'unidentified', reason: 'no_clear_match', candidates: [] };
    }

    // 5. The album: the engine's rules, the tag's id as identity, a look
    // before any create.
    const settlement = await resolveAlbum(store, artist.id, identity.album, identity);
    if (settlement.kind === 'ambiguous') {
      return {
        outcome: 'unidentified',
        reason: 'no_clear_match',
        candidates: trackedCandidates(settlement.rows),
      };
    }

    // The folder's first resolution is its memory, and it stays.
    if (folder !== '' && !resolvedFolders.has(folder)) {
      resolvedFolders.set(folder, {
        albumId: settlement.albumId,
        foldedTitle: foldTitle(identity.album),
      });
    }
    return settleLink(evidence, settlement.albumId, settlement.created, identity);
  }

  async function settleLink(
    evidence: MusicFileEvidence,
    albumId: string,
    created: boolean,
    identity: MusicIdentity,
  ): Promise<MusicIdentifyOutcome> {
    await deps.store.linkTrackFile({
      albumId,
      // The schema's own default: a disc folder or tag names the disc, and
      // a file that names none is on disc 1 — the engine's fallback (#160).
      discNumber: identity.disc ?? 1,
      // Never guessed (#642): a track number the tags and the path both
      // lack leaves the row keyed by its file link alone, on no position.
      trackNumber: identity.track,
      title: identity.title,
      quality: parseMusicQuality(evidence.filePath),
      // The row's file path is the absolute one, the convention the books
      // identify writes (#687 review).
      libraryFileId: evidence.fileId,
      filePath: evidence.absolutePath,
    });
    // The first file link dates the album (#638/#639's rule); a later file
    // never re-dates it — the store's set-when-null keeps that promise.
    await deps.store.setAlbumAddedDate(albumId, now());
    return { outcome: 'linked', albumId, created };
  }
}