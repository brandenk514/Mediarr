import { createOpenLibraryClient } from '@mediarr/module-books';
import { createMusicBrainzClient } from '@mediarr/module-music';

/**
 * The real clients of MusicBrainz and OpenLibrary, against answers made up in
 * the form and at the addresses that both document.
 */

const mbid = (kind: string, number: number) =>
  `${kind.repeat(8)}-0000-4000-8000-${String(number).padStart(12, '0')}`;

export const artistId = (number: number) => mbid('a', number);
export const albumId = (number: number) => mbid('b', number);
/** MusicBrainz merged this album into album 1. */
export const MERGED_ALBUM_ID = mbid('b', 91);

const ARTISTS = new Map([
  [artistId(1), 'Nova Lane'],
  [artistId(2), 'The Tall Ships'],
]);

const credit = (...numbers: number[]) =>
  numbers.map((number) => {
    const id = artistId(number);
    return { name: ARTISTS.get(id), artist: { id, name: ARTISTS.get(id) } };
  });

const ALBUMS = [
  { number: 1, title: 'First Light', date: '2019-03-01', type: 'Album', by: credit(1) },
  { number: 2, title: 'Second Sun', date: '2021', type: 'Album', by: credit(1) },
  { number: 3, title: 'Together', date: '2020-05', type: 'EP', by: credit(1, 2) },
  { number: 4, title: 'By nobody', date: '', type: 'Album', by: [] },
  // There is no fifth.
  { number: 6, title: '?', date: '2017', type: 'Album', by: credit(1) },
  { number: 7, title: 'First Light', date: '1994-05', type: 'Album', by: credit(1) },
  // What the second is merged into, when a test says so.
  { number: 8, title: 'Second Sun', date: '2021', type: 'Album', by: credit(1) },
].map(({ number, title, date, type, by }) => ({
  id: albumId(number),
  title,
  'primary-type': type,
  'first-release-date': date,
  'artist-credit': by,
}));

const AUTHORS = new Map([
  ['OL1A', 'Ida Quill'],
  ['OL2A', 'Tom Reed'],
]);

const WORKS = [
  { key: 'OL10W', title: 'The Long Field', year: 1950, by: ['OL1A'] },
  { key: 'OL11W', title: 'Short Road', year: 1960, by: ['OL1A'] },
  { key: 'OL12W', title: 'Two Hands', year: 1970, by: ['OL2A', 'OL1A'] },
  { key: 'OL13W', title: 'By nobody', year: 1980, by: [] },
  // There is no fifth.
  { key: 'OL15W', title: '?', year: 1990, by: ['OL1A'] },
];

function musicBrainz({ pathname, searchParams }: URL, currentId: (id: string) => string): unknown {
  const [, , , kind, id] = pathname.split('/');
  if (kind === 'artist') {
    if (id === undefined) return { artists: [] };
    const name = ARTISTS.get(id);
    return name && { id, name, 'sort-name': name };
  }
  if (id !== undefined && searchParams.get('inc') === 'artist-credits') {
    return ALBUMS.find((album) => album.id === currentId(id));
  }
  return undefined;
}

function openLibrary({ pathname, searchParams }: URL): unknown {
  if (pathname === '/search.json') {
    const key = /^key:"\/works\/(\w+)"$/.exec(searchParams.get('q') ?? '')?.[1];
    return {
      docs: WORKS.filter((work) => work.key === key).map((work) => ({
        key: `/works/${work.key}`,
        title: work.title,
        author_key: work.by,
        author_name: work.by.map((author) => AUTHORS.get(author)),
        first_publish_year: work.year,
      })),
    };
  }
  const work = WORKS.find(({ key }) => pathname === `/works/${key}.json`);
  if (work) {
    const authors = work.by.map((key) => ({ author: { key: `/authors/${key}` } }));
    return { key: `/works/${work.key}`, title: work.title, authors };
  }
  const [, author, isList] = /^\/authors\/(\w+?)(\/works)?\.json$/.exec(pathname) ?? [];
  const name = author && AUTHORS.get(author);
  if (!name) return undefined;
  const written = WORKS.filter(({ by }) => by.includes(author));
  return isList
    ? { entries: written.map(({ key, title }) => ({ key: `/works/${key}`, title })) }
    : { key: `/authors/${author}`, name };
}

export interface TestWorksOptions {
  /** Asked before each answer. */
  isDown?: () => boolean;
  /** Runs before each answer. */
  meanwhile?: () => Promise<unknown>;
  /** The id that MusicBrainz has for an album now. */
  currentId?: (id: string) => string;
}

export function createTestWorks({
  isDown = () => false,
  meanwhile = async () => undefined,
  currentId = (id) => id,
}: TestWorksOptions = {}) {
  const from = (answer: (url: URL) => unknown) => async (address: string) => {
    await meanwhile();
    if (isDown()) return { status: 503, json: async () => ({}) };
    const body = answer(new URL(address));
    return { status: body === undefined ? 404 : 200, json: async () => body ?? {} };
  };
  const idNow = (id: string) => currentId(id === MERGED_ALBUM_ID ? albumId(1) : id);
  const quick = { minRequestIntervalMs: 0, cacheTtlMs: 0 };
  return {
    music: createMusicBrainzClient({ ...quick, fetchImpl: from((url) => musicBrainz(url, idNow)) }),
    books: createOpenLibraryClient({ ...quick, fetchImpl: from(openLibrary) }),
  };
}
