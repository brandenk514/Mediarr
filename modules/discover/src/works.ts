import {
  parsePreciseDate,
  titleKey,
  type DiscoverCreatorDto,
  type DiscoverWorkDto,
  type DiscoverWorkType,
} from '@mediarr/shared';
import type { BooksCatalog, BooksCatalogWork } from '@mediarr/module-books';
import type {
  MusicCatalog,
  MusicCatalogAlbum,
  MusicMetadataProvider,
} from '@mediarr/module-music';

/** An album or a book as its provider has it (#616). */
export type Work = Omit<DiscoverWorkDto, 'status' | 'libraryId'>;

export interface CreatorWorks extends DiscoverCreatorDto {
  works: Work[];
  isCut: boolean;
}

/** One provider. Its failures come as they are: `MusicMetadataError`, `BooksMetadataError`. */
export interface WorkCatalog {
  /** `signal` says that nobody waits for the answer any more. */
  search(
    query: string,
    signal?: AbortSignal,
  ): Promise<{ works: Work[]; creators: DiscoverCreatorDto[] }>;
  /** Null when there is none with this id, or nobody is known to have made it. */
  find(providerId: string): Promise<Work | null>;
  creator(id: string): Promise<CreatorWorks | null>;
}

export type WorkCatalogs = Record<DiscoverWorkType, WorkCatalog>;

export interface WorkCatalogClients {
  music: MusicCatalog & Pick<MusicMetadataProvider, 'searchArtists' | 'getArtist'>;
  books: BooksCatalog;
}

const yearOf = ({ releaseDate }: Pick<Work, 'releaseDate'>) => releaseDate?.slice(0, 4) ?? null;

/** Two of one title and maker are different works when they are known to be from different years. */
export function mayBeSameYear(a: string | null, b: string | null): boolean {
  return a === null || b === null || a === b;
}

/**
 * Each title of a creator once. Editions are one work for both providers, but
 * OpenLibrary often has one book as several works, and MusicBrainz an album
 * and an EP of the same name; the library's rule is by name as well.
 */
export function withoutRepeats(works: readonly Work[]): Work[] {
  const kept: Work[] = [];
  const byTitle = new Map<string, number[]>();
  for (const work of works) {
    const key = JSON.stringify([work.creators[0]?.id, titleKey(work.title)]);
    const places = byTitle.get(key) ?? [];
    const place = places.find((at) => mayBeSameYear(yearOf(kept[at]!), yearOf(work)));
    if (place === undefined) {
      byTitle.set(key, [...places, kept.length]);
      kept.push(work);
    } else if (kept[place]!.kind === 'ep' && work.kind === 'album') {
      kept[place] = work;
    }
  }
  return kept;
}

const COVER_OF_ALBUM = 'https://coverartarchive.org/release-group';
const DATE_LENGTH = { year: 4, month: 7, day: 10 } as const;

function fromAlbum(album: MusicCatalogAlbum): Work {
  const released = parsePreciseDate(album.firstReleaseDate);
  const kind = album.primaryType?.toLowerCase();
  return {
    type: 'album',
    providerId: album.releaseGroupId,
    title: album.title,
    note: album.disambiguation,
    creators: album.artists.map(({ artistMbid: id, name }) => ({ id, name })),
    kind: kind === 'album' || kind === 'ep' ? kind : null,
    releaseDate: released && released.date.slice(0, DATE_LENGTH[released.precision]),
    // Whether there is a cover would take one more request for each album.
    posterUrl: `${COVER_OF_ALBUM}/${album.releaseGroupId}/front-500`,
  };
}

function fromBook(work: BooksCatalogWork): Work {
  const year = work.firstPublishYear;
  return {
    type: 'book',
    providerId: work.workKey,
    title: work.title,
    note: null,
    creators: work.authors.map(({ authorKey: id, name }) => ({ id, name })),
    kind: null,
    releaseDate: year !== null && year > 0 && year <= 9999 ? String(year).padStart(4, '0') : null,
    posterUrl: work.coverImageUrl,
  };
}

/** The makers of the works found whose names have all the words of the search. */
function creatorsNamed(query: string, works: readonly Work[]): DiscoverCreatorDto[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = works
    .flatMap(({ creators }) => creators)
    .filter(({ name }) => words.every((word) => name.toLowerCase().includes(word)));
  return [...new Map(found.map((one) => [one.id, { ...one, note: null }])).values()];
}

/** Nobody can be asked for a work of nobody: the library keeps both by their maker. */
const listed = (works: Work[]) => withoutRepeats(works.filter(({ creators }) => creators.length > 0));

const KIND_ORDER = ['album', 'ep', null];

export function createWorkCatalogs({ music, books }: WorkCatalogClients): WorkCatalogs {
  return {
    album: {
      async search(query, signal) {
        // MusicBrainz is often busy for one of the two. The albums are what was
        // asked for, and they name some of the artists as well.
        const [albums, artists] = await Promise.all([
          music.searchAlbums(query, signal),
          music.searchArtists(query, signal).catch(() => null),
        ]);
        const works = albums.map(fromAlbum);
        return {
          works: listed(works),
          creators:
            artists?.map(({ artistMbid, name, disambiguation }) => ({
              ...{ id: artistMbid.toLowerCase(), name, note: disambiguation },
            })) ?? creatorsNamed(query, works),
        };
      },
      async find(providerId) {
        const work = fromAlbum(await music.findAlbum(providerId));
        return work.creators.length === 0 ? null : work;
      },
      async creator(id) {
        const artist = await music.getArtist(id);
        if (artist === null) return null;
        const { albums, isCut } = await music.listAlbums(id);
        const works = listed(albums.map(fromAlbum)).sort(
          (a, b) =>
            KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
            (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''),
        );
        return { id, name: artist.name, note: artist.disambiguation, works, isCut };
      },
    },
    book: {
      async search(query, signal) {
        const works = (await books.searchWorks(query, signal)).map(fromBook);
        // One more request would answer with many people who wrote nothing.
        return { works: listed(works), creators: creatorsNamed(query, works) };
      },
      async find(providerId) {
        const found = await books.findWork(providerId);
        return found === null || found.authors.length === 0 ? null : fromBook(found);
      },
      async creator(id) {
        const { works: found, isCut } = await books.listWorks(id);
        const works = found.map(fromBook);
        const author = works.flatMap(({ creators }) => creators).find((one) => one.id === id);
        return author === undefined ? null : { ...author, note: null, works: listed(works), isCut };
      },
    },
  };
}
