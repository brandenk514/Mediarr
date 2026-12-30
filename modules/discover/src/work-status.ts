import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { bookLacksFile } from '@mediarr/module-books';
import { albumHasFile, trackHasFile } from '@mediarr/module-music';
import { titleKey, toPlacedName, type DiscoverWorkType } from '@mediarr/shared';
import type { LibraryStatus } from './library-status.js';
import { mayBeSameYear, type Work } from './works.js';

export type WorkRef = Pick<Work, 'providerId' | 'title' | 'creators' | 'releaseDate'> & {
  /** The title in the library that is known to be this work, whatever its name. */
  libraryId?: string | null;
};

export interface WorkStatusStore {
  /** The works that are in the library or requested, by the provider's id. */
  statuses(type: DiscoverWorkType, works: WorkRef[], now: Date): Promise<Map<string, LibraryStatus>>;
}

interface LibraryWork {
  id: string;
  /** Null until it is matched; an album can have the id of one of its releases instead. */
  providerId: string | null;
  title: string;
  year: number | null;
  /** YYYY-MM-DD; at a precision of a month or a year, the first day of it. */
  date: string | null;
  creatorId: string | null;
  creatorName: string;
  hasFile: boolean;
  isComplete: boolean;
}

/** A name as the library may have it: as the provider writes it, or as a folder can be called. */
const namesOf = ({ name }: { name: string }) => [name, toPlacedName(name)];

/**
 * The library's own title for a work. Imports know albums and books by name
 * only, so without the id it is the title by the same artist or author, unless
 * the years are known to differ. Adding goes by the same rule: it would refuse
 * a second one.
 */
export function findInLibrary(work: WorkRef, rows: readonly LibraryWork[]): LibraryWork | undefined {
  const isByCreator = (row: LibraryWork) =>
    work.creators.some((creator) =>
      row.creatorId === null
        ? namesOf(creator).includes(row.creatorName)
        : creator.id === row.creatorId,
    );
  const yearOf = ({ year, date }: LibraryWork) => String(year ?? date?.slice(0, 4) ?? '') || null;
  return (
    rows.find((row) => row.providerId === work.providerId) ??
    rows.find((row) => row.id === work.libraryId) ??
    rows.find(
      (row) =>
        titleKey(row.title) === titleKey(work.title) &&
        isByCreator(row) &&
        mayBeSameYear(yearOf(row), work.releaseDate?.slice(0, 4) ?? null),
    )
  );
}

function statusOf({ hasFile, isComplete, date }: LibraryWork, now: Date) {
  if (hasFile) return isComplete ? ('available' as const) : ('partly_available' as const);
  return date !== null && new Date(date) > now ? ('not_released' as const) : ('missing' as const);
}

export function createWorkStatusStore(db: MediarrDb): WorkStatusStore {
  const { musicAlbums, musicArtists, musicTracks, bookBooks, bookAuthors, mediaRequests } = schema;

  function lookedFor(works: WorkRef[]) {
    const creators = works.flatMap((work) => work.creators);
    return {
      providerIds: works.map(({ providerId }) => providerId),
      libraryIds: works.flatMap(({ libraryId }) => libraryId ?? []),
      creatorIds: [...new Set(creators.map(({ id }) => id))],
      names: [...new Set(creators.flatMap(namesOf))],
    };
  }

  async function albums(works: WorkRef[]): Promise<LibraryWork[]> {
    const { providerIds, libraryIds, creatorIds, names } = lookedFor(works);
    const lacksTracks = sql`exists (${db
      .select({ one: sql`1` })
      .from(musicTracks)
      .where(and(eq(musicTracks.albumId, musicAlbums.id), sql`not (${trackHasFile()})`))})`;
    return db
      .select({
        id: musicAlbums.id,
        providerId: musicAlbums.releaseGroupId,
        title: musicAlbums.title,
        year: musicAlbums.year,
        date: musicAlbums.firstReleaseDate,
        creatorId: musicArtists.artistMbid,
        creatorName: musicArtists.name,
        hasFile: sql<boolean>`${albumHasFile(db)}`,
        isComplete: sql<boolean>`${musicAlbums.mediaItemId} is not null or not ${lacksTracks}`,
      })
      .from(musicAlbums)
      .innerJoin(musicArtists, eq(musicArtists.id, musicAlbums.artistId))
      .where(
        or(
          inArray(musicAlbums.releaseGroupId, providerIds),
          inArray(musicAlbums.id, libraryIds),
          inArray(musicArtists.artistMbid, creatorIds),
          and(isNull(musicArtists.artistMbid), inArray(musicArtists.name, names)),
        ),
      );
  }

  async function books(works: WorkRef[]): Promise<LibraryWork[]> {
    const { providerIds, libraryIds, creatorIds, names } = lookedFor(works);
    const rows = await db
      .select({
        id: bookBooks.id,
        providerId: bookBooks.workKey,
        title: bookBooks.title,
        year: bookBooks.year,
        date: bookBooks.publishDate,
        creatorId: bookAuthors.authorKey,
        creatorName: bookAuthors.name,
        lacksFile: sql<boolean>`${bookLacksFile(db)}`,
      })
      .from(bookBooks)
      .innerJoin(bookAuthors, eq(bookAuthors.id, bookBooks.authorId))
      .where(
        or(
          inArray(bookBooks.workKey, providerIds),
          inArray(bookBooks.id, libraryIds),
          inArray(bookAuthors.authorKey, creatorIds),
          and(isNull(bookAuthors.authorKey), inArray(bookAuthors.name, names)),
        ),
      );
    return rows.map(({ lacksFile, ...row }) => ({ ...row, hasFile: !lacksFile, isComplete: true }));
  }

  return {
    async statuses(type, works, now) {
      if (works.length === 0) return new Map();
      const [rows, pending] = await Promise.all([
        (type === 'album' ? albums : books)(works),
        db
          .select({ providerId: mediaRequests.providerId })
          .from(mediaRequests)
          .where(
            and(
              eq(mediaRequests.status, 'pending'),
              eq(mediaRequests.module, type === 'album' ? 'music' : 'books'),
              inArray(mediaRequests.providerId, works.map(({ providerId }) => providerId)),
            ),
          ),
      ]);
      const statuses = new Map<string, LibraryStatus>(
        pending.map(({ providerId }) => [providerId, { libraryId: null, status: 'requested' }]),
      );
      // What the library has says more than a request that nobody decided yet.
      for (const work of works) {
        const row = findInLibrary(work, rows);
        if (row) statuses.set(work.providerId, { libraryId: row.id, status: statusOf(row, now) });
      }
      return statuses;
    },
  };
}
