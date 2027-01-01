import {
  foldTitle,
  type LibraryFileCandidates,
  type LibraryFileReason,
} from '@mediarr/shared';
import { articleFirst, creditLeads, readsLike } from '../matching.js';
import { isBetterQuality } from '../quality/grade.js';
import {
  discFolderNumber,
  indexLooseTrackNumbers,
  musicFolderKey,
  parseMusicQuality,
  parseMusicTrackPath,
  splitDiscSuffix,
} from './filename.js';
import { decideFolderArtists, type FolderArtist, type TrackClaim } from './folder-artists.js';
import type { MusicAlbumIdsRow, MusicIdentifyStore, MusicNamedAlbumRow } from './identify-store.js';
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
 * albums, keyed by the folder with any trailing disc folder stripped, so
 * "Artist/Album/Disc 1" and "Artist/Album/Disc 2" are one unit. It starts
 * with what the library already links there, so a later run knows the folder
 * too. The memory supplies the album to files whose tags name none; a file
 * whose tags claim another album, artist or release group than any the
 * folder holds resolves on its own claim, because a flat folder can hold
 * several albums (#714 review).
 *
 * Compilations go under "Various Artists" rather than one artist per
 * track. The album artist in the tags decides, that name or another. Without
 * one, the compilation tag or an artist folder of that name does, and else the
 * files of the folder together: see folder-artists.ts (#714 second review).
 * The compilation signal wins over any MusicBrainz id the tags carry, and the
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
  /**
   * When the album first came out, where a reissue says so: the year a tracked
   * album carries, while `date` is the reissue's own (#714 review).
   */
  originalDate: string | null;
  track: number | null;
  disc: number | null;
  compilation: boolean;
  musicBrainz: {
    releaseGroup: string | null;
    /** The edition's id: an old row can hold it in the release group's place (#173). */
    release: string | null;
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
  /**
   * The track has a file that is at least as good (#714 review). Music has no
   * table for the other copies: no track points at this one, so the store
   * lists it again, and it takes the track once that file is gone (TV's rule).
   */
  | { outcome: 'version'; albumId: string }
  /**
   * Only when the caller said it can come back: see MusicIdentifyOptions. The
   * files whose tags name an album come back first: the others join theirs.
   */
  | { outcome: 'later'; isAlbumTagged: boolean }
  | {
      outcome: 'unidentified';
      reason: Extract<LibraryFileReason, 'no_clear_match'>;
      candidates: LibraryFileCandidates;
    };

export interface MusicIdentifyOptions {
  /**
   * The caller asks again, at the end of the run, for a file that is answered
   * with `later`: one whose tags name no album, in a folder that has none yet,
   * or whose tags name only an artist that is not the folder's. The files after
   * it may name the folder's album, or show whose it is (#714 review).
   */
  canComeBack?: boolean;
  /** The album that a person chose for the file (#645): only its track is still to be found. */
  chosenAlbumId?: string | null;
}

export interface MusicIdentifyDeps {
  store: MusicIdentifyStore;
  /** The clock the album's add date is stamped with; tests pin it. */
  now?: () => Date;
}

/** The guesses of one file stay a bounded handful (#645's list, not a dump). */
const MAX_CANDIDATES = 5;

/** The artist compilations are attributed to (#642). */
const VARIOUS_ARTISTS = 'Various Artists';

function isVariousArtists(name: string | null): boolean {
  return name !== null && readsLike(name, VARIOUS_ARTISTS);
}

/** One album of a folder, with the names its row and its files know it by. */
interface AlbumMemory {
  albumId: string;
  titles: string[];
  artistNames: string[];
  releaseGroupId: string | null;
  /** Its artist was decided by all files with this title, so a file it left out is no part. */
  isDecided: boolean;
}

function toMemory(
  album: MusicNamedAlbumRow,
  claimed?: { album: string; artistName: string | null; isDecided: boolean },
): AlbumMemory {
  return {
    albumId: album.albumId,
    titles: claimed === undefined ? [album.title] : [album.title, claimed.album],
    artistNames: [articleFirst(album.artistName), claimed?.artistName ?? null].filter(
      (name) => name !== null,
    ),
    releaseGroupId: album.releaseGroupId,
    isDecided: claimed?.isDecided ?? false,
  };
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
  // Some taggers write 0000 for a year they do not know.
  return match === null ? null : Number(match[1]) || null;
}

/**
 * The album folder a file belongs to: its directory, minus a trailing disc
 * folder, so the files of one album's disc subfolders share one unit — the
 * parser skips a disc folder under the same depth rule (#642).
 */
export function albumFolderOf(filePath: string): string {
  return withoutDiscFolder(musicFolderKey(filePath));
}

function withoutDiscFolder(folder: string): string {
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
  /** Whether the tags name the album; without that, the folder's album goes first. */
  isAlbumTagged: boolean;
  /** The album's name as the path gives it, for the folder rule. */
  pathAlbum: string | null;
  artistName: string | null;
  /** Who the tags name: the album's artist, or only the track's. */
  albumArtist: string | null;
  trackArtist: string | null;
  /** The artist the folders name. */
  folderArtist: string | null;
  artistMbid: string | null;
  title: string | null;
  /** Every year the file is known by, the album's own first. */
  years: number[];
  track: number | null;
  disc: number | null;
  /** The disc is a folder that the path alone takes for an album ("The Wall/CD2"). */
  isDiscFolder: boolean;
  compilation: boolean;
  releaseGroupId: string | null;
  releaseId: string | null;
}

/**
 * The MusicBrainz id of the artist that `artistName` names (#714 review). A
 * track artist's id belongs to the album's artist only when both are the same
 * name, and one id out of several names one of them, not the whole credit.
 */
function readArtistMbid(tags: MusicFileTags | null, artistName: string | null): string | null {
  if (tags === null) {
    return null;
  }
  const { albumArtists, artists } = tags.musicBrainz;
  if (albumArtists.length > 0) {
    return albumArtists.length === 1 ? (albumArtists[0] ?? null) : null;
  }
  const isAlbumsArtist =
    tags.artist !== null &&
    artistName !== null &&
    readsLike(articleFirst(tags.artist), artistName);
  return isAlbumsArtist && artists.length === 1 ? (artists[0] ?? null) : null;
}

/** An artist's name from the tags or the path, "Beatles, The" the right way round. */
function firstArtist(...values: Array<string | null | undefined>): string | null {
  const name = firstText(...values);
  return name === null ? null : articleFirst(name);
}

/**
 * The merged claims: tags first, the path fills whatever they miss. The
 * path parse is the module's own (#32/#280 rules — the same one the import
 * engine attributes with), so a file the engine placed and a file the
 * scanner found are read the same way.
 */
function readIdentity(
  evidence: MusicFileEvidence,
  folderNumbers: ReadonlySet<number> | undefined,
): MusicIdentity {
  const tags = evidence.tags;
  const path = parseMusicTrackPath(evidence.filePath, { folderNumbers });
  const segments = evidence.filePath.split('/').slice(0, -1);
  // The folders alone: a file name can name the artist of its track.
  const folderArtist = firstArtist(parseMusicTrackPath([...segments, '_'].join('/')).artist);
  const tagged = firstText(tags?.album);
  const { album: albumTag, disc: albumTagDisc } =
    tagged === null ? { album: null, disc: null } : splitDiscSuffix(tagged);
  // "The Wall/CD2" reads as the album "CD2" by The Wall, unless the tags name
  // the album: then the folder is the disc (#714 second review).
  const lastFolder = segments.at(-1) ?? '';
  const isDiscFolder =
    path.discNumber === null &&
    discFolderNumber(lastFolder) !== null &&
    albumTag !== null &&
    !readsLike(albumTag, lastFolder);
  const albumArtist = firstArtist(tags?.albumArtist);
  const trackArtist = firstArtist(tags?.artist);
  // The folder's artist with guests is still the folder's artist, spelled as
  // the tags do: a folder cannot be called "AC/DC".
  const lead =
    trackArtist === null || folderArtist === null
      ? undefined
      : creditLeads(trackArtist).find((name) => readsLike(name, folderArtist));
  const artistName = albumArtist ?? lead ?? trackArtist ?? firstArtist(path.artist);
  const years = [
    parseYear(tags?.originalDate ?? null),
    parseYear(tags?.date ?? null),
    path.albumYear,
  ].filter((year) => year !== null);
  return {
    album: albumTag ?? path.album,
    isAlbumTagged: albumTag !== null,
    pathAlbum: path.album,
    // The album artist is the album's identity; the track artist fills only
    // a single-artist file that carries no album-artist tag.
    artistName,
    albumArtist,
    trackArtist: lead ?? trackArtist,
    folderArtist,
    artistMbid: readArtistMbid(tags, artistName),
    title: firstText(tags?.title, path.title),
    years: [...new Set(years)],
    track: tags?.track ?? path.trackNumber,
    disc:
      tags?.disc ??
      albumTagDisc ??
      (isDiscFolder ? discFolderNumber(lastFolder) : path.discNumber),
    isDiscFolder,
    // A named album artist is the album's, flag or not (#714 second review).
    compilation:
      albumArtist === null
        ? tags?.compilation === true || isVariousArtists(folderArtist)
        : isVariousArtists(albumArtist),
    releaseGroupId: tags?.musicBrainz.releaseGroup ?? null,
    releaseId: tags?.musicBrainz.release ?? null,
  };
}

/** Whether the row's release group is another one than the file's tags name (#276). */
function isOtherReleaseGroup(
  row: { releaseGroupId: string | null },
  identity: MusicIdentity,
): boolean {
  return (
    identity.releaseGroupId !== null &&
    row.releaseGroupId !== null &&
    row.releaseGroupId !== identity.releaseGroupId &&
    row.releaseGroupId !== identity.releaseId
  );
}

/**
 * Whether a file belongs to an album its folder already holds (#642, #714
 * review). A flat folder can hold several albums, two of them with one title,
 * so the artist and the release group must not say otherwise. The artist of a
 * track is a weak sign: guests are normal. It counts only where the path
 * vouches for neither the album nor its artist.
 */
function belongsTo(memory: AlbumMemory, identity: MusicIdentity): boolean {
  if (identity.releaseGroupId !== null && memory.releaseGroupId === identity.releaseGroupId) {
    return true;
  }
  if (isOtherReleaseGroup(memory, identity)) {
    return false;
  }
  const isTitle = (name: string | null) =>
    name !== null && memory.titles.some((title) => readsLike(title, name));
  const isArtist = (name: string | null) =>
    name !== null && memory.artistNames.some((artist) => readsLike(artist, name));
  if (identity.isAlbumTagged && !isTitle(identity.album)) {
    return false;
  }
  const isCompilation = isArtist(VARIOUS_ARTISTS);
  if (identity.compilation) {
    // A file without a word about it takes the folder's album, whoever's it is.
    return isCompilation || (!identity.isAlbumTagged && identity.trackArtist === null);
  }
  if (identity.albumArtist !== null) {
    return isArtist(identity.albumArtist);
  }
  if (identity.trackArtist === null || isCompilation) {
    return true;
  }
  return (
    isArtist(identity.trackArtist) ||
    isArtist(identity.folderArtist) ||
    (isTitle(identity.pathAlbum) && !(memory.isDecided && identity.isAlbumTagged))
  );
}

/**
 * Whether the tags name an artist of the track that need not be the album's:
 * not the folder's, and nothing says whose album it is (#714 second review).
 */
function isArtistOpen(evidence: MusicFileEvidence, identity: MusicIdentity): boolean {
  return (
    !identity.compilation &&
    identity.albumArtist === null &&
    (evidence.tags?.musicBrainz.albumArtists ?? []).length === 0 &&
    identity.trackArtist !== null &&
    (identity.folderArtist === null || !readsLike(identity.trackArtist, identity.folderArtist))
  );
}

/** The files of one folder that name one album and leave its artist open. */
interface OpenAlbum {
  claims: Map<string, TrackClaim>;
  decide: ((claim: TrackClaim) => FolderArtist) | null;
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
  | { kind: 'settled'; album: MusicNamedAlbumRow; created: boolean }
  | { kind: 'ambiguous'; rows: MusicAlbumRow[] };

type AlbumArtist = { id: string; name: string };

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
 * - A name alone finds its row — exact, the placed form a path-safe match
 *   reads ("AC DC" for "AC/DC"), or the only one that reads like it
 *   ("Guns N’ Roses") — or births the row.
 *
 * Null when there is no name to find or create by: a file with an id but no
 * name anywhere is recorded unidentified, never guessed into a new artist.
 */
async function resolveArtist(
  store: MusicIdentifyStore,
  identity: MusicIdentity,
): Promise<AlbumArtist | null> {
  if (identity.compilation) {
    const va = await store.findArtistByName(VARIOUS_ARTISTS, null);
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
    const byName = await store.findArtistByName(identity.artistName, identity.artistMbid);
    if (byName !== null) {
      await store.backfillArtistMbid(byName.id, identity.artistMbid);
      return byName;
    }
    return store.createArtist({ name: identity.artistName, artistMbid: identity.artistMbid });
  }
  if (identity.artistName === null) {
    return null;
  }
  const byName = await store.findArtistByName(identity.artistName, null);
  return byName ?? store.createArtist({ name: identity.artistName, artistMbid: null });
}

/** resolveByTitle for a file known by several years: the first that settles it. */
function resolveByYears(matches: MusicAlbumRow[], years: readonly number[]): string | null {
  if (years.length === 0) {
    return resolveByTitle(matches, null);
  }
  for (const year of years) {
    const resolved = resolveByTitle(matches, year);
    if (resolved !== null) {
      return resolved;
    }
  }
  return null;
}

/**
 * The album a file's artist claims (#642), by the engine's rules (#276).
 * Before any create, the rows already tracked are looked up (the books rule,
 * #643): a second folder of the same album finds the row the first folder's
 * files created instead of duplicating it, and a tracked row that lacks the
 * tag's release-group id gets it (set-when-null). A row with another release
 * group is another album, whatever its title. Several title-equal rows under
 * one artist are the engine's own tie — the known years break it, a tie that
 * survives is ambiguity the file is recorded with, and #645's person chooses;
 * it is never created alongside.
 *
 * The album claim arrives as its own parameter: the caller has settled it
 * (the rules' step 3), and the function never creates an album for a file
 * without one.
 */
async function resolveAlbum(
  store: MusicIdentifyStore,
  artist: AlbumArtist,
  album: string,
  identity: MusicIdentity,
): Promise<AlbumSettlement> {
  const matches = (await store.findAlbumsByTitle(artist.id, album)).filter(
    (row) => !isOtherReleaseGroup(row, identity),
  );
  const resolved = resolveByYears(matches, identity.years);
  const row = matches.find((match) => match.id === resolved);
  if (row !== undefined) {
    if (identity.releaseGroupId !== null && row.releaseGroupId === null) {
      await store.backfillAlbumReleaseGroupId(row.id, identity.releaseGroupId);
    }
    return {
      kind: 'settled',
      album: {
        albumId: row.id,
        title: row.title,
        artistName: artist.name,
        releaseGroupId: row.releaseGroupId ?? identity.releaseGroupId,
      },
      created: false,
    };
  }
  if (matches.length > 1) {
    return { kind: 'ambiguous', rows: matches };
  }
  const created = await store.createAlbum({
    artistId: artist.id,
    title: album,
    year: identity.years[0] ?? null,
    releaseGroupId: identity.releaseGroupId,
  });
  return {
    kind: 'settled',
    album: {
      albumId: created.id,
      title: album,
      artistName: artist.name,
      releaseGroupId: identity.releaseGroupId,
    },
    created: true,
  };
}

/**
 * The music identifier (#642), made per run: it remembers the albums of each
 * album folder, the way the TV identifier remembers each folder's series
 * (#641), so one album's files settle once per run — the second file of an
 * album folder links without re-resolving, and the disc subfolders of one
 * album are one unit. A file whose tags claim an album the folder does not
 * hold yet resolves on its own claim and adds to it; a file whose tags claim
 * none takes the folder's first. It also remembers the files it answered with
 * `later`, because they decide together whose album theirs is.
 */
export function createMusicIdentifier(
  deps: MusicIdentifyDeps,
): (
  evidence: MusicFileEvidence,
  options?: MusicIdentifyOptions,
) => Promise<MusicIdentifyOutcome> {
  const folders = new Map<string, AlbumMemory[]>();
  const openAlbums = new Map<string, OpenAlbum>();
  /** The ids of the albums that files with ids were added to. */
  const idsOfAlbums = new Map<string, MusicAlbumIdsRow>();
  /** The numbers the last asked folder's files start with: files come by folder. */
  let numbered: { folder: string; numbers: ReadonlySet<number> | undefined } | null = null;
  const now = deps.now ?? (() => new Date());
  return identifyFile;

  async function identifyFile(
    evidence: MusicFileEvidence,
    { canComeBack = false, chosenAlbumId = null }: MusicIdentifyOptions = {},
  ): Promise<MusicIdentifyOutcome> {
    const { store } = deps;
    // 1. A file already linked is step 1 (#642): the track row it points at
    // answers, and a row without a link that the path matches takes the file link:
    // what the library says outranks a guess (the books rule, #643).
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
      const { albumId } = byPath;
      await withIds(albumId, readIdentity(evidence, undefined), async (tx) => {
        const adopted = await tx.adoptTrackFile({
          trackId: byPath.id,
          libraryFileId: evidence.fileId,
        });
        if (!adopted) {
          // The row gained a link meanwhile — another run's answer stands.
          throw new Error('The track was linked to another file meanwhile');
        }
      });
      return { outcome: 'linked', albumId, created: false };
    }

    const own = readIdentity(evidence, await folderNumbers(evidence));
    if (chosenAlbumId !== null && (await store.albumIds(chosenAlbumId)) !== null) {
      return store.transaction((tx) => settleLink(tx, evidence, chosenAlbumId, false, own));
    }
    const folder = albumFolderOf(evidence.filePath);

    // 2. An album the folder already holds, in this run or an earlier one,
    // when the file's own claims do not say otherwise.
    const memories = await albumsOf(folder, evidence);
    const memory = memories.find((album) => belongsTo(album, own));
    if (memory !== undefined) {
      return joinAlbum(evidence, memory, own);
    }

    // 3. The files after this one may still name the folder's album, or show
    // whose it is.
    const isOpen = folder !== '' && isArtistOpen(evidence, own);
    if (canComeBack && folder !== '' && (!own.isAlbumTagged || isOpen)) {
      if (isOpen) {
        holdOpen(evidence, own);
      }
      return { outcome: 'later', isAlbumTagged: own.isAlbumTagged };
    }
    const decided = isOpen ? decideOpen(evidence, own) : null;
    const identity = decided ?? own;
    if (identity.artistName !== own.artistName) {
      const joined = memories.find((album) => belongsTo(album, identity));
      if (joined !== undefined) {
        return joinAlbum(evidence, joined, identity);
      }
    }
    // Without any claim there is nothing to go on — recorded unidentified with
    // no guesses, the way a nameless file is (#642).
    const album = identity.album;
    if (album === null) {
      return { outcome: 'unidentified', reason: 'no_clear_match', candidates: [] };
    }

    // One transaction (#714 review): a file whose row goes away meanwhile
    // must not leave an album without tracks behind — that is a missing
    // album, and it would be downloaded.
    const { outcome, settled } = await store.transaction(async (tx) => {
      const settlement = await findOrCreateAlbum(tx, album, identity);
      if (settlement === null || settlement.kind === 'ambiguous') {
        const answer: MusicIdentifyOutcome = {
          outcome: 'unidentified',
          reason: 'no_clear_match',
          candidates: settlement === null ? [] : trackedCandidates(settlement.rows),
        };
        return { outcome: answer, settled: null };
      }
      return {
        outcome: await settleLink(
          tx,
          evidence,
          settlement.album.albumId,
          settlement.created,
          identity,
        ),
        settled: settlement.album,
      };
    });
    if (settled !== null) {
      // Only now: the transaction may have failed.
      const artistName = identity.compilation ? null : identity.artistName;
      memories.push(toMemory(settled, { album, artistName, isDecided: decided !== null }));
    }
    return outcome;
  }

  /** Adds a file to an album its folder holds. */
  async function joinAlbum(
    evidence: MusicFileEvidence,
    memory: AlbumMemory,
    identity: MusicIdentity,
  ): Promise<MusicIdentifyOutcome> {
    const { albumId } = memory;
    const outcome = await withIds(albumId, identity, (tx) =>
      settleLink(tx, evidence, albumId, false, identity),
    );
    // A file with another release group is no part of it from now on.
    memory.releaseGroupId ??= idsOfAlbums.get(albumId)?.releaseGroupId ?? null;
    return outcome;
  }

  /**
   * Does `work` for a file of an album that is there already, and gives the
   * album and its artist the ids in the file's tags where they have none and
   * no other row has them (#714 second review): a library from before the scanner has no
   * ids, and nothing else would give its artists one. The artist's only when it is
   * the one the tags name. One look per album, not one per file.
   */
  async function withIds<T>(
    albumId: string,
    identity: MusicIdentity,
    work: (tx: MusicIdentifyStore) => Promise<T>,
  ): Promise<T> {
    const { releaseGroupId, artistName } = identity;
    // Various Artists is nobody MusicBrainz could tell anything about.
    const artistMbid = identity.compilation ? null : identity.artistMbid;
    if (releaseGroupId === null && artistMbid === null) {
      return deps.store.transaction(work);
    }
    const { result, ids } = await deps.store.transaction(async (tx) => {
      const result = await work(tx);
      const known = idsOfAlbums.get(albumId) ?? (await tx.albumIds(albumId));
      if (known === null) {
        return { result, ids: null };
      }
      // One try each, whatever comes of it.
      const ids = { ...known };
      if (releaseGroupId !== null && ids.releaseGroupId === null) {
        ids.releaseGroupId = releaseGroupId;
        if ((await tx.findAlbumByReleaseGroupId(releaseGroupId)) === null) {
          await tx.backfillAlbumReleaseGroupId(albumId, releaseGroupId);
        }
      }
      if (
        artistMbid !== null &&
        ids.artistMbid === null &&
        artistName !== null &&
        readsLike(articleFirst(ids.artistName), artistName)
      ) {
        ids.artistMbid = artistMbid;
        await tx.backfillArtistMbid(ids.artistId, artistMbid);
      }
      return { result, ids };
    });
    if (ids !== null) {
      idsOfAlbums.set(albumId, ids);
    }
    return result;
  }

  /** The files that decide together: those of one folder and its discs, with one album title. */
  function openAlbumOf(evidence: MusicFileEvidence, identity: MusicIdentity): OpenAlbum {
    const folder = albumFolderOf(evidence.filePath);
    const unit = identity.isDiscFolder ? folder.split('/').slice(0, -1).join('/') : folder;
    const root = evidence.absolutePath.slice(0, -evidence.filePath.length);
    const title = identity.album ?? '';
    const key = JSON.stringify([root, unit, foldTitle(title) || title.trim()]);
    const open = openAlbums.get(key) ?? { claims: new Map(), decide: null };
    openAlbums.set(key, open);
    return open;
  }

  function claimOf(identity: MusicIdentity): TrackClaim {
    return {
      trackArtist: identity.trackArtist ?? '',
      artistMbid: identity.artistMbid,
      disc: identity.disc ?? 1,
      track: identity.track,
      releaseGroupId: identity.releaseGroupId,
    };
  }

  function holdOpen(evidence: MusicFileEvidence, identity: MusicIdentity): void {
    openAlbumOf(evidence, identity).claims.set(evidence.fileId, claimOf(identity));
  }

  /** Whose album it is, by all files that were held for it; null when this one was not. */
  function decideOpen(
    evidence: MusicFileEvidence,
    identity: MusicIdentity,
  ): MusicIdentity | null {
    const open = openAlbumOf(evidence, identity);
    if (!open.claims.has(evidence.fileId)) {
      return null;
    }
    open.decide ??= decideFolderArtists([...open.claims.values()]);
    const artist = open.decide(claimOf(identity));
    return artist.kind === 'various'
      ? { ...identity, compilation: true, artistName: VARIOUS_ARTISTS, artistMbid: null }
      : {
          ...identity,
          albumArtist: artist.name,
          artistName: artist.name,
          artistMbid: artist.artistMbid,
        };
  }

  /**
   * 4. The album (#642): the release group the tags name is identity and goes
   * first — an artist created before that lookup would stay behind without
   * albums (#714 review). Then the artist, compilations under Various
   * Artists, and the engine's rules under it. Null without an artist.
   */
  async function findOrCreateAlbum(
    store: MusicIdentifyStore,
    album: string,
    identity: MusicIdentity,
  ): Promise<AlbumSettlement | null> {
    if (identity.releaseGroupId !== null) {
      const byGroup = await store.findAlbumByReleaseGroupId(identity.releaseGroupId);
      if (byGroup !== null) {
        return { kind: 'settled', album: byGroup, created: false };
      }
    }
    const artist = await resolveArtist(store, identity);
    return artist === null ? null : resolveAlbum(store, artist, album, identity);
  }

  /** The folder's albums, starting with those the library links there already. */
  async function albumsOf(folder: string, evidence: MusicFileEvidence): Promise<AlbumMemory[]> {
    // The root folder itself is no album.
    if (folder === '') {
      return [];
    }
    // Two root folders can hold a folder of one name.
    const root = evidence.absolutePath.slice(0, -evidence.filePath.length);
    const key = `${root}${folder}`;
    let memories = folders.get(key);
    if (memories === undefined) {
      const known = await deps.store.albumsUnderFolder({
        libraryFileId: evidence.fileId,
        folder,
      });
      memories = known
        .filter((row) => withoutDiscFolder(row.folder) === folder)
        .map((row) => toMemory(row));
      folders.set(key, memories);
    }
    return memories;
  }

  /**
   * What tells "10 Airbag" from "99 Problems": the numbers of the folder's
   * other files, as the import engine asks for them. Only for a file whose
   * tags have no number and whose name may start with one.
   */
  async function folderNumbers(
    evidence: MusicFileEvidence,
  ): Promise<ReadonlySet<number> | undefined> {
    if (
      (evidence.tags?.track ?? null) !== null ||
      indexLooseTrackNumbers([evidence.filePath]).size === 0
    ) {
      return undefined;
    }
    const key = evidence.absolutePath.slice(0, evidence.absolutePath.lastIndexOf('/'));
    if (numbered?.folder !== key) {
      const paths = await deps.store.filesInFolder({
        libraryFileId: evidence.fileId,
        folder: evidence.filePath.slice(0, Math.max(evidence.filePath.lastIndexOf('/'), 0)),
      });
      const numbers = indexLooseTrackNumbers(paths).get(musicFolderKey(evidence.filePath));
      numbered = { folder: key, numbers };
    }
    return numbered.numbers;
  }

  /**
   * Puts the file on its track. Another file that is still there keeps the
   * track unless this one is better (the movies rule, #640): the one that
   * loses is a version. Two songs with one number — the discs of an album in
   * folders that name none — are no versions of each other: the second is a
   * track of its own, on no position (#714 review).
   */
  async function settleLink(
    store: MusicIdentifyStore,
    evidence: MusicFileEvidence,
    albumId: string,
    created: boolean,
    identity: MusicIdentity,
  ): Promise<MusicIdentifyOutcome> {
    const quality = parseMusicQuality(evidence.filePath);
    // The schema's own default: a disc folder or tag names the disc, and
    // a file that names none is on disc 1 — the engine's fallback (#160).
    const discNumber = identity.disc ?? 1;
    // Never guessed (#642): a track number the tags and the path both
    // lack leaves the row keyed by its file link alone, on no position.
    let trackNumber = identity.track;
    const holder =
      trackNumber === null ? null : await store.fileOfTrack({ albumId, discNumber, trackNumber });
    if (holder !== null && holder.libraryFileId !== evidence.fileId) {
      const isOtherSong =
        holder.libraryFileId !== null &&
        holder.title !== null &&
        identity.title !== null &&
        !readsLike(holder.title, identity.title);
      if (isOtherSong) {
        trackNumber = null;
      } else if (
        holder.libraryFileId === null
          ? // A file of the older library: an equal one is most likely this
            // very file under another path.
            isBetterQuality(holder.quality, quality)
          : !isBetterQuality(quality, holder.quality)
      ) {
        return { outcome: 'version', albumId };
      }
    }
    await store.linkTrackFile({
      albumId,
      discNumber,
      trackNumber,
      title: identity.title,
      quality,
      // The row's file path is the absolute one, the convention the books
      // identify writes (#687 review).
      libraryFileId: evidence.fileId,
      filePath: evidence.absolutePath,
    });
    // The first file link dates the album (#638/#639's rule); a later file
    // never re-dates it — the store's set-when-null keeps that promise.
    await store.setAlbumAddedDate(albumId, now());
    return { outcome: 'linked', albumId, created };
  }
}
