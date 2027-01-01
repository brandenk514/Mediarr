import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import type { BookBookDetailDto, ProgressTitleDto } from '@mediarr/shared';
import { SendBookButton } from '../components/SendBook';
import { PlayLink } from '../components/PlayLink';
import { Tabs } from '../components/Tabs';
import { useGetButton } from '../components/GetButton';
import { TitleDetails } from '../components/TitleDetails';
import { markTexts, TitleMarks } from '../components/TitleMarks';
import { TitlePopUp } from '../components/TitlePopUp';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { markState } from '../lib/play-time';
import { useReadingBook, useTitleProgress } from '../lib/progress';
import { titleAddress } from '../lib/titles';
import { useFollowGets } from '../lib/wanted-gets';
import { BookManage } from './BookManage';
import { BookEditions } from './BookEditions';

const withFile = ({ editions }: BookBookDetailDto) =>
  editions.filter(({ filePath }) => filePath !== null).length;

/** One edition with a file is enough to read the book. */
function statusText(
  t: TFunction,
  detail: BookBookDetailDto,
  progress: ProgressTitleDto | undefined,
): string {
  const parts = [withFile(detail) === 0 ? t('book.noFile') : t('title.inLibrary')];
  if (!detail.book.monitored) parts.push(t('title.notMonitored'));
  parts.unshift(...markTexts(t, 'book', markState(progress)));
  return parts.join(' · ');
}

/** What Mediarr knows about the book beyond its editions. */
function Details({ detail }: { detail: BookBookDetailDto }) {
  const { t } = useTranslation();
  const { book, editions, qualityProfileName } = detail;
  const profile = qualityProfileName ?? t('title.details.defaultProfile');
  return (
    <TitleDetails
      rows={[
        {
          label: t('book.details.files'),
          value: t('book.details.filesOf', { withFile: withFile(detail), count: editions.length }),
        },
        { label: t('title.details.profile'), value: t('book.details.profileFrom', { profile }) },
        { label: t('book.details.openLibrary'), value: book.workKey },
      ]}
    />
  );
}

/** Editions, and Manage for admins or Details for everyone else. */
function BookTabs({ detail, readable }: { detail: BookBookDetailDto; readable: string[] }) {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  const [tab, setTab] = useState<'editions' | 'manage'>('editions');
  return (
    <Tabs
      label={detail.book.title}
      value={tab}
      onChange={setTab}
      tabs={[
        {
          id: 'editions',
          label: t('book.editions.title'),
          content: (
            <BookEditions
              name={detail.book.title}
              editions={detail.editions}
              readable={readable}
            />
          ),
        },
        {
          id: 'manage',
          label: isAdmin ? t('title.manage') : t('title.details.title'),
          // A look at the editions must not lose a release search.
          keepsState: true,
          content: (
            <div className="space-y-8">
              <BookManage detail={detail} isAdmin={isAdmin}>
                <Details detail={detail} />
              </BookManage>
            </div>
          ),
        },
      ]}
    />
  );
}

/** The pop-up of one book, at /books/books/:id (#591). */
export default function BookDetail({ onUnknown }: { onUnknown: () => void }) {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const query = useQuery({
    queryKey: ['books', 'books', id],
    queryFn: () => api.bookDetail(id),
  });
  const detail = query.data;
  const progress = useTitleProgress('book', id);
  const marks = markState(progress.data);
  const editions = useReadingBook(id, detail !== undefined).data?.editions ?? [];
  // Not before it is known which of the two it says.
  const read = editions.length > 0 && marks !== undefined && (
    <PlayLink
      title={{ type: 'book', id }}
      name={detail?.book.title ?? ''}
      isStarted={marks.isStarted}
      look="main"
    />
  );
  useFollowGets('books');
  const get = useGetButton({ module: 'books', id, name: detail?.book.title ?? '' }, 'accent');
  const isMissing = detail !== undefined && withFile(detail) === 0;

  return (
    <TitlePopUp
      key={id}
      kind={t('kinds.book')}
      title={
        detail && {
          title: detail.book.title,
          cover: detail.coverUrl,
          shape: 'book',
          action: isMissing ? get.button : read,
          actionNote: isMissing && get.note,
          marks: marks?.hasFile && (
            <>
              <TitleMarks
                title={{ type: 'book', id }}
                name={detail.book.title}
                state={marks}
              />
              <SendBookButton bookId={id} name={detail.book.title} />
            </>
          ),
          status: statusText(t, detail, progress.data),
          overview: null,
          facts: [
            detail.authorName,
            detail.book.year === null
              ? t('kinds.book')
              : t('kinds.bookFrom', { year: detail.book.year }),
            t('book.editions.count', { count: detail.editions.length }),
          ],
          creator: {
            name: detail.authorName,
            to: titleAddress('author', detail.book.authorId),
          },
        }
      }
      query={query}
      loadingText={t('book.loading')}
      errorText={t('book.error')}
      onUnknown={onUnknown}
    >
      {detail && <BookTabs detail={detail} readable={editions.map((edition) => edition.id)} />}
    </TitlePopUp>
  );
}
