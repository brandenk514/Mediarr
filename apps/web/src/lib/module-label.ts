import type { TFunction } from 'i18next';

/** The name of a kind of media: "Movies". An unknown one goes by its id. */
export function moduleLabel(t: TFunction, moduleId: string): string {
  switch (moduleId) {
    case 'tv':
      return t('tv.title');
    case 'movies':
      return t('movies.title');
    case 'music':
      return t('music.title');
    case 'books':
      return t('books.title');
    case 'audiobooks':
      return t('audiobooks.title');
    default:
      return moduleId;
  }
}
