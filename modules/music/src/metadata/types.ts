import type {
  MusicAlbumMetadata,
  MusicMetadata,
  MusicMetadataSearchHit,
  MusicReleaseGroupRef,
  MusicReleaseGroupSearchHit,
  MusicReleaseMetadata,
} from '@mediarr/shared';

/**
 * What a getAlbum caller wants beyond the group's own record. The album
 * views take the Cover Art Archive cover with it; the metadata refresh
 * (#596 review) throws the cover away, so it asks for the group without
 * the extra request — at the client's one-per-second throttle, that request
 * is what turns a large sweep into hours.
 */
export interface MusicAlbumOptions {
  /** Fetch the cover art too — the default; false skips the CASA request. */
  includeCoverArt?: boolean;
}

/**
 * Music metadata source (M6, issue #39). MusicBrainz is the only provider —
 * Lidarr parity: Lidarr itself is MusicBrainz-only, and Discogs is a
 * documented non-goal for now (issue #39 asks for the decision on file).
 * Cover art comes from the Cover Art Archive (CASA), folded into getAlbum
 * so callers make one call per album view.
 *
 * Failures surface as MusicMetadataError with a static reason code —
 * upstream bodies, URLs and query text never leak into messages, mirroring
 * MovieMetadataProvider. There is no `unauthorized` reason: MusicBrainz is
 * anonymous (a descriptive User-Agent is required by their policy, not a
 * credential), so the movies module's 503 provider_not_configured path has
 * no counterpart here.
 */
export interface MusicMetadataProvider {
  /** `signal` says that nobody waits for the answer any more; it rejects with an AbortError then. */
  searchArtists(query: string, signal?: AbortSignal): Promise<MusicMetadataSearchHit[]>;
  /** Null when MusicBrainz has no artist with that MBID. */
  getArtist(artistMbid: string): Promise<MusicMetadata | null>;
  /**
   * The release groups an artist+album query reads like (#642): the
   * album-level search the release-group backfill runs — "which group is
   * this album". MusicBrainz answers with a relevance score, and the
   * credited artists when it answers them at all; the clear-match rule
   * checks the claimed artist against the credits.
   */
  searchReleaseGroups(
    artistName: string,
    albumTitle: string,
  ): Promise<MusicReleaseGroupSearchHit[]>;
  /**
   * The artist's whole discography. getArtist's `releases` stop at the 25
   * entries MusicBrainz puts in a lookup.
   */
  listReleaseGroups(artistMbid: string): Promise<MusicReleaseGroupRef[]>;
  /**
   * Null when MusicBrainz has no release group with that MBID. With
   * `includeCoverArt: false` the cover art is not fetched and
   * `coverArtUrl` answers null (#596 review).
   */
  getAlbum(releaseGroupId: string, options?: MusicAlbumOptions): Promise<MusicAlbumMetadata | null>;
  /** Null when MusicBrainz has no release with that MBID. */
  getRelease(releaseMbid: string): Promise<MusicReleaseMetadata | null>;
}

/** A release group with who made it, for someone who looks for music to ask for (#616). */
export interface MusicCatalogAlbum extends MusicReleaseGroupRef {
  /** The credited artists, in MusicBrainz's order; empty when it names none. */
  artists: { artistMbid: string; name: string }[];
}

/** Finding albums that the library does not have (#616), at the same source and pace. */
export interface MusicCatalog {
  /**
   * Albums and EPs whose title and artist together have every word of the
   * query. `signal` as for `searchArtists`.
   */
  searchAlbums(query: string, signal?: AbortSignal): Promise<MusicCatalogAlbum[]>;
  /** With the current id, where MusicBrainz merged the release group into another. */
  findAlbum(releaseGroupId: string): Promise<MusicCatalogAlbum>;
  /** An artist's albums and EPs, up to a limit: some have thousands. */
  listAlbums(artistMbid: string): Promise<{ albums: MusicCatalogAlbum[]; isCut: boolean }>;
}

export type MusicMetadataErrorReason =
  | 'not_found'
  | 'rate_limited'
  | 'upstream'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response';

export class MusicMetadataError extends Error {
  readonly reason: MusicMetadataErrorReason;

  constructor(reason: MusicMetadataErrorReason) {
    super(`music metadata provider failure: ${reason}`);
    this.name = 'MusicMetadataError';
    this.reason = reason;
  }
}