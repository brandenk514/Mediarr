import { titleKey, type MusicReleaseGroupRef } from '@mediarr/shared';

/** What the seeding needs to know about an album the artist already has. */
export interface TrackedAlbum {
  id: string;
  title: string;
  /** May hold a release MBID instead: the import falls back to one. */
  releaseGroupId: string | null;
  year: number | null;
}

export interface AlbumSeedPlan {
  /** Release groups to add as file-less albums. */
  inserts: MusicReleaseGroupRef[];
  /** Albums in the library that are certainly one of the release groups. */
  matches: Array<{ albumId: string; releaseGroupId: string }>;
}

/** Of several release groups with one title, the album is the one to track. */
const TYPE_ORDER = ['Album', 'EP', 'Single'];

function typeRank(group: MusicReleaseGroupRef): number {
  const rank = TYPE_ORDER.indexOf(group.primaryType ?? '');
  return rank === -1 ? TYPE_ORDER.length : rank;
}

/**
 * Decides which release groups of an artist become new albums (issue #219).
 *
 * An artist gets at most one album per title. The library import and the
 * wanted search both go by artist and title, so a second "The Bends" (the
 * single next to the album) could never receive its files and would be
 * searched for ever. For the same reason a title the library already holds
 * is never added again, whatever ids the row carries.
 */
export function planAlbumSeeds(
  tracked: readonly TrackedAlbum[],
  groups: readonly MusicReleaseGroupRef[],
): AlbumSeedPlan {
  const plan: AlbumSeedPlan = { inserts: [], matches: [] };
  const heldIds = new Set(tracked.map((album) => album.releaseGroupId));
  const byTitle = new Map<string, MusicReleaseGroupRef[]>();
  for (const group of groups) {
    const key = titleKey(group.title);
    byTitle.set(key, [...(byTitle.get(key) ?? []), group]);
  }
  for (const [key, sameTitle] of byTitle) {
    // A title with nothing a path can hold ("???") is unreachable too.
    if (key === '' || sameTitle.some((group) => heldIds.has(group.releaseGroupId))) {
      continue;
    }
    const albums = tracked.filter((album) => titleKey(album.title) === key);
    if (albums.length === 0) {
      const [first] = [...sameTitle].sort((a, b) => typeRank(a) - typeRank(b));
      if (first !== undefined) {
        plan.inserts.push(first);
      }
      continue;
    }
    const [album] = albums;
    if (album === undefined || albums.length > 1 || album.releaseGroupId !== null) {
      continue;
    }
    // Known years that differ rule a release group out (#276).
    const candidates = sameTitle.filter(
      (group) =>
        album.year === null ||
        group.firstReleaseYear === null ||
        group.firstReleaseYear === album.year,
    );
    const [match] = candidates;
    if (match !== undefined && candidates.length === 1) {
      plan.matches.push({ albumId: album.id, releaseGroupId: match.releaseGroupId });
    }
  }
  return plan;
}
