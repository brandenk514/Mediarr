import type { TFunction } from 'i18next';
import type { SearchTitleDto } from '@mediarr/shared';
import type { TileShape } from '../components/PosterTile';

export type TitleKind = SearchTitleDto['kind'];

/**
 * Everything a cover can be of. A podcast's episodes are podcasts too. In full,
 * not from `TitleKind`: lint runs before the shared types are built, and would
 * take `kind="movie"` for text.
 */
export type MediaKind =
  | 'series'
  | 'movie'
  | 'album'
  | 'book'
  | 'audiobook'
  | 'audiobookAuthor'
  | 'audiobookSeries'
  | 'podcast'
  | 'artist'
  | 'author'
  /** Someone on TMDB: an actor, a director or anyone else who worked on a title. */
  | 'person';

export const KIND_SHAPE: Record<TitleKind, TileShape> = {
  series: 'wide',
  movie: 'wide',
  artist: 'round',
  album: 'square',
  author: 'round',
  book: 'book',
  audiobook: 'square',
  audiobookAuthor: 'round',
  audiobookSeries: 'square',
};

/** The title's own address: a pop-up (`lib/pop-up.ts`), or a page for artists and authors. */
export function titleAddress(kind: TitleKind, id: string): string {
  switch (kind) {
    case 'series':
      return `/tv/series/${id}`;
    case 'movie':
      return `/movies/${id}`;
    case 'artist':
      return `/music/artists/${id}`;
    case 'album':
      return `/music/albums/${id}`;
    case 'author':
      return `/books/authors/${id}`;
    case 'book':
      return `/books/books/${id}`;
    // The audiobook pages arrive with #413; until then the addresses lead
    // nowhere (#411 keeps the search from answering a kind it cannot route).
    case 'audiobook':
      return `/audiobooks/${id}`;
    case 'audiobookAuthor':
      return `/audiobooks/authors/${id}`;
    case 'audiobookSeries':
      return `/audiobooks/series/${id}`;
  }
}

/**
 * Where a title's pop-up starts, added to its address. Both are only a start:
 * without a use for them, such as a title that has its match, they do nothing.
 */
export const IDENTIFY_PARAM = 'identify';
export const SEASON_PARAM = 'season';

/** Straight to the search for the title's TMDB match, for an admin. */
export function identifyAddress(kind: 'series' | 'movie', id: string): string {
  return `${titleAddress(kind, id)}?${IDENTIFY_PARAM}`;
}

export function seasonAddress(seriesId: string, seasonNumber: number): string {
  return `${titleAddress('series', seriesId)}?${SEASON_PARAM}=${seasonNumber}`;
}

/** What a title is, such as "1927 movie". */
export function kindText(t: TFunction, kind: MediaKind, year: number | null): string {
  switch (kind) {
    case 'series':
      return year === null ? t('kinds.series') : t('kinds.seriesFrom', { year });
    case 'movie':
      return year === null ? t('kinds.movie') : t('kinds.movieFrom', { year });
    case 'artist':
      return t('kinds.artist');
    case 'album':
      return t('kinds.album');
    case 'author':
      return t('kinds.author');
    case 'book':
      return t('kinds.book');
    case 'audiobook':
      return t('kinds.audiobook');
    case 'audiobookAuthor':
      return t('kinds.audiobookAuthor');
    case 'audiobookSeries':
      return t('kinds.audiobookSeries');
    case 'podcast':
      return t('kinds.podcast');
    case 'person':
      return t('kinds.person');
  }
}
