import type { TFunction } from 'i18next';
import type { ComponentProps } from 'react';
import type { BookLibraryBookDto } from '@mediarr/shared';
import type { PosterTile } from '../components/PosterTile';
import { titleAddress } from '../lib/titles';
import { bookFormatLabel } from './book-helpers';

/** How many books an author has, and how many of them lack a file. */
export function bookCountText(t: TFunction, count: number, missing: number): string {
  const books = t('books.bookCount', { count });
  return missing === 0 ? books : `${books} · ${t('library.missingCount', { count: missing })}`;
}

function filesText(t: TFunction, { hasFile, missing, formats }: BookLibraryBookDto): string {
  if (!hasFile) return missing ? t('library.missing') : t('library.noFiles');
  return formats.length === 0
    ? t('book.editions.unknownFormat')
    : formats.map(bookFormatLabel).join(', ');
}

/** A book's tile, on the page of its author or, with `author`, among those of others. */
export function bookTile(
  t: TFunction,
  book: BookLibraryBookDto,
  author?: string,
): ComponentProps<typeof PosterTile> {
  const parts = [author ?? book.year?.toString(), filesText(t, book)];
  if (!book.monitored) parts.push(t('title.notMonitored'));
  return {
    kind: 'book',
    shape: 'book',
    title: book.title,
    artwork: book.coverUrl,
    to: titleAddress('book', book.id),
    caption: parts.filter((part) => part !== undefined).join(' · '),
    captionTone: book.missing ? 'problem' : 'plain',
    dimmed: !book.hasFile,
  };
}
