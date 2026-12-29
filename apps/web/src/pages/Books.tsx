import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { authorPhotoUrl, type BookWantedEditionDto } from '@mediarr/shared';
import { LibraryHeader } from '../components/LibraryHeader';
import { useListState } from '../components/ListLink';
import { TileLibrary } from '../components/TileLibrary';
import { WantedLists } from '../components/WantedLists';
import { api } from '../lib/api';
import { useViewParam } from '../lib/list-params';
import { usePageTitle } from '../lib/page-title';
import { titleAddress } from '../lib/titles';
import { bookFormatLabel, bookQualityBadgeText } from './book-helpers';
import { bookCountText, bookTile } from './book-tiles';

function Authors() {
  const { t } = useTranslation();
  const listState = useListState();
  return (
    <TileLibrary
      searchLabel={t('books.searchAuthors')}
      queryKey={['books', 'library']}
      load={async (query) => {
        const { authors, total } = await api.booksLibrary(query);
        return { rows: authors, total };
      }}
      pagerLabel={t('books.authorPages')}
      error={t('books.authorsError')}
      loading={t('books.loadingAuthors')}
      empty={t('books.noAuthors')}
      tile={(author) => {
        const books = bookCountText(t, author.bookCount, author.missingCount);
        return {
          kind: 'author',
          shape: 'round',
          title: author.name,
          artwork: authorPhotoUrl(author.authorKey),
          to: titleAddress('author', author.id),
          state: listState,
          caption: author.monitored ? books : `${books} · ${t('title.notMonitored')}`,
        };
      }}
    />
  );
}

function AllBooks() {
  const { t } = useTranslation();
  return (
    <TileLibrary
      searchLabel={t('books.searchBooks')}
      queryKey={['books', 'books']}
      load={async (query) => {
        const { books, total } = await api.books(query);
        return { rows: books, total };
      }}
      pagerLabel={t('books.bookPages')}
      error={t('books.booksError')}
      loading={t('books.loadingBooks')}
      empty={t('books.noBooks')}
      tile={(book) => bookTile(t, book, book.authorName)}
    />
  );
}

function upgradeText(t: TFunction, edition: BookWantedEditionDto): string {
  const isbn = edition.isbn13 ?? edition.isbn10;
  const values = {
    author: edition.authorName,
    current: bookQualityBadgeText(edition.quality),
    preferred: bookFormatLabel(edition.preferredQuality.format),
  };
  return isbn === null
    ? t('books.upgrade', values)
    : t('books.upgradeIsbn', { ...values, isbn });
}

/** Books without a file, and editions whose format could be better. */
function Wanted() {
  const { t } = useTranslation();
  return (
    <WantedLists
      module="books"
      missing={{
        queryKey: ['books', 'wanted', 'missing'],
        load: async (query) => {
          const { books, total } = await api.booksMissing(query);
          return { rows: books, total };
        },
        error: t('books.missingError'),
        empty: t('wanted.nothingMissing'),
        titleId: (book) => book.id,
        row: (book) => ({
          title: book.title,
          detail: book.authorName,
          to: titleAddress('book', book.id),
          shape: 'book',
          artwork: book.coverUrl,
          artworkName: book.title,
        }),
      }}
      upgrades={{
        queryKey: ['books', 'wanted', 'upgrades'],
        load: async (query) => {
          const { upgradeCandidates, upgradeCandidatesTotal } = await api.bookWanted(query);
          return { rows: upgradeCandidates, total: upgradeCandidatesTotal };
        },
        error: t('books.upgradesError'),
        titleId: (edition) => edition.bookId,
        row: (edition) => ({
          title: edition.bookTitle,
          detail: upgradeText(t, edition),
          to: titleAddress('book', edition.bookId),
          shape: 'book',
          artwork: edition.coverUrl,
          artworkName: edition.bookTitle,
        }),
      }}
    />
  );
}

/** The authors and books in the library, and what is still wanted for them (#594). */
export default function Books() {
  const { t } = useTranslation();
  usePageTitle(t('books.title'));
  const [view, setView] = useViewParam(['authors', 'books', 'wanted']);
  return (
    <div className="space-y-6 pt-6">
      <LibraryHeader
        title={t('books.title')}
        label={t('books.view')}
        views={[
          { id: 'authors', label: t('books.authors') },
          { id: 'books', label: t('books.title') },
          { id: 'wanted', label: t('library.wanted') },
        ]}
        value={view}
        onChange={setView}
      />
      {view === 'authors' && <Authors />}
      {view === 'books' && <AllBooks />}
      {view === 'wanted' && <Wanted />}
    </div>
  );
}
