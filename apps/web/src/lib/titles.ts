import type { TFunction } from 'i18next';
import type { SearchTitleDto } from '@mediarr/shared';
import type { TileShape } from '../components/PosterTile';

export type TitleKind = SearchTitleDto['kind'];

export const KIND_SHAPE: Record<TitleKind, TileShape> = {
  series: 'wide',
  movie: 'wide',
  artist: 'round',
  album: 'square',
  author: 'round',
  book: 'book',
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
  }
}

/** What a title is, such as "1927 movie". */
export function kindText(t: TFunction, kind: TitleKind, year: number | null): string {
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
  }
}
