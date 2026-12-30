import { foldTitle } from '@mediarr/shared';
import { creditLeads, featuringArtist } from '../matching.js';

/**
 * Whose album the files of one folder are when their tags name only the
 * artists of the tracks (#714 second review). No single file can tell: the
 * three artists of a compilation look like three albums until all are seen.
 */

/** What one file says about it. */
export interface TrackClaim {
  trackArtist: string;
  /** The track artist's own MusicBrainz id, when there is exactly one. */
  artistMbid: string | null;
  disc: number;
  track: number | null;
  releaseGroupId: string | null;
}

export type FolderArtist =
  | { kind: 'various' }
  | { kind: 'artist'; name: string; artistMbid: string | null };

/** What two spellings of a name share; symbols alone stand for themselves. */
function keyOf(name: string): string {
  return foldTitle(name) || name.trim();
}

/**
 * Answers for the files with one album title in one folder:
 *
 * - one artist, with or without guests: the album is by that artist;
 * - several artists: one album by various artists;
 * - several artists that have the same track numbers, and either several tracks
 *   each or a single each: these are albums of their own that share a title,
 *   each by its artist. The numbers alone do not show that: they also come
 *   twice in a compilation of two discs without disc tags, or with one wrong
 *   number (#714 third review).
 *
 * Release groups that differ are different albums, and files that share one are
 * one album whatever their numbers say.
 */
export function decideFolderArtists(
  claims: readonly TrackClaim[],
): (claim: TrackClaim) => FolderArtist {
  const groups = new Set(claims.map((claim) => claim.releaseGroupId).filter((id) => id !== null));
  if (groups.size > 1) {
    const deciders = new Map(
      [...groups, null].map((id) => [
        id,
        decideOneAlbum(claims.filter((claim) => claim.releaseGroupId === id)),
      ]),
    );
    return (claim) => (deciders.get(claim.releaseGroupId) ?? ownArtist)(claim);
  }
  return decideOneAlbum(claims);
}

function ownArtist({ trackArtist, artistMbid }: TrackClaim): FolderArtist {
  return { kind: 'artist', name: trackArtist, artistMbid };
}

function decideOneAlbum(claims: readonly TrackClaim[]): (claim: TrackClaim) => FolderArtist {
  // The names a credit may be shortened to: someone's whole credit, or what
  // stands before "feat.". "Simon" is nobody here unless a track is by Simon.
  const names = new Map<string, { name: string; artistMbid: string | null }>();
  for (const { trackArtist, artistMbid } of claims) {
    const lead = featuringArtist(trackArtist);
    if (lead !== null && !names.has(keyOf(lead))) {
      names.set(keyOf(lead), { name: lead, artistMbid: null });
    }
    const known = names.get(keyOf(trackArtist));
    if (known === undefined || known.artistMbid === null) {
      names.set(keyOf(trackArtist), { name: trackArtist, artistMbid });
    }
  }
  const leadOf = ({ trackArtist }: TrackClaim): string =>
    creditLeads(trackArtist)
      .map(keyOf)
      .find((key) => names.has(key)) ?? keyOf(trackArtist);

  const leads = new Set<string>();
  const holders = new Map<string, string>();
  let isTwice = false;
  for (const claim of claims) {
    const lead = leadOf(claim);
    leads.add(lead);
    if (claim.track !== null) {
      const position = `${claim.disc}/${claim.track}`;
      isTwice ||= (holders.get(position) ?? lead) !== lead;
      holders.set(position, lead);
    }
  }
  const isOneRelease = claims.every(
    ({ releaseGroupId }) => releaseGroupId !== null && releaseGroupId === claims[0]?.releaseGroupId,
  );
  // Two albums: each artist has several tracks, or each file is a single.
  const isSeveral = isTwice && (claims.length >= 2 * leads.size || holders.size === 1);
  if (leads.size > 1 && (isOneRelease || !isSeveral)) {
    return () => ({ kind: 'various' });
  }
  return (claim) => {
    const artist = names.get(leadOf(claim));
    return artist === undefined ? ownArtist(claim) : { kind: 'artist', ...artist };
  };
}
