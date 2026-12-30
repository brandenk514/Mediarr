import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { BookEditionDto } from '@mediarr/shared';
import { PlayLink } from '../components/PlayLink';
import { EmptyState } from '../components/states';
import { bookFormatLabel } from './book-helpers';

/** The format, and whether a file of it can't be compared with a quality profile. */
function formatText(t: TFunction, { format, filePath, quality }: BookEditionDto): string {
  const known = quality?.format ?? format;
  const label = known === null ? t('book.editions.unknownFormat') : bookFormatLabel(known);
  return filePath !== null && quality === null
    ? t('book.editions.ungraded', { format: label })
    : label;
}

/** The Editions tab of a book (#591). */
export function BookEditions({
  name,
  editions,
  readable,
}: {
  /** Of the book. */
  name: string;
  editions: BookEditionDto[];
  /** The ids of those that the reader can open. */
  readable: string[];
}) {
  const { t } = useTranslation();
  if (editions.length === 0) return <EmptyState>{t('book.editions.empty')}</EmptyState>;
  return (
    <ul className="-mt-3">
      {editions.map((edition) => {
        const isbn = edition.isbn13 ?? edition.isbn10;
        return (
          <li
            key={edition.id}
            className="flex items-center justify-between gap-4 border-b border-line-strong py-3 text-[15px] text-ink-muted wrap-anywhere"
          >
            <div className="min-w-0 space-y-0.5">
              <p className="text-[17px] font-semibold text-ink">{formatText(t, edition)}</p>
              {isbn !== null && <p>{t('book.editions.isbn', { isbn })}</p>}
              {edition.filePath === null ? (
                <p className="text-accent-ink">{t('book.editions.noFile')}</p>
              ) : (
                <p>{edition.filePath}</p>
              )}
            </div>
            {readable.includes(edition.id) && (
              <PlayLink
                title={{ type: 'book', id: edition.bookId, editionId: edition.id }}
                name={t('book.editions.named', { name, format: formatText(t, edition) })}
                isStarted={false}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}
