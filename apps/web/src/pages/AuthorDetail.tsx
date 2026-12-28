import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { authorPhotoUrl, type BookLibraryDetailDto } from '@mediarr/shared';
import { CreatorPage, type Creator } from '../components/CreatorPage';
import { api } from '../lib/api';
import { bookCountText, bookTile } from './book-tiles';

function authorCreator(t: TFunction, { author, books }: BookLibraryDetailDto): Creator {
  return {
    name: author.name,
    picture: authorPhotoUrl(author.authorKey),
    monitored: author.monitored,
    countText: bookCountText(t, books.length, books.filter(({ missing }) => missing).length),
    titles: books.map((book) => ({ id: book.id, ...bookTile(t, book) })),
    details: [
      { label: t('title.details.folder'), value: author.path },
      { label: t('book.details.openLibrary'), value: author.authorKey },
    ],
    saveMonitored: (monitored) => api.setAuthorMonitored(author.id, monitored),
    profile: {
      profileId: author.qualityProfileId,
      queryKey: 'book-quality-profiles',
      load: api.bookQualityProfiles,
      save: (profileId) => api.setAuthorQualityProfile(author.id, profileId),
    },
    releases: {
      hint: t('releases.hints.book', { query: author.name }),
      search: (q) => api.bookReleasesSearch(q),
      grabElsewhere: t('author.grab'),
    },
  };
}

/** The page of one author, at /books/authors/:id (#594). */
export default function AuthorDetail() {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const query = useQuery({
    queryKey: ['books', 'library', id],
    queryFn: () => api.bookAuthorDetail(id),
  });
  return (
    <CreatorPage
      key={id}
      library={{ to: '/books', label: t('author.back'), children: t('books.title') }}
      kind={t('kinds.author')}
      creator={query.data && authorCreator(t, query.data)}
      query={query}
      loadingText={t('author.loading')}
      errorText={t('author.error')}
      queryKey={['books']}
      profileNote={t('author.profileNote')}
      empty={t('author.empty')}
    />
  );
}
