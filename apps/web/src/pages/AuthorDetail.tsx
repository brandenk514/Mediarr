import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { BookDto, BookLibraryDetailDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ArtworkImage } from '../components/ArtworkImage';
import { manageErrorText } from '../lib/error-text';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';
import { DetailHeader, DetailStatus } from '../components/DetailPage';
import { ControlRow, MonitoredSwitch, QualityProfileSelect } from '../components/ManagementControls';
import { ErrorMessage } from '../components/Message';
import { MonitoredDot } from '../components/StatusDot';
import { BackToList } from '../components/ListLink';
import { TitleLink } from '../components/TitleLink';
import { usePageTitle } from '../lib/page-title';

/**
 * Author detail page (issue #46): the header and the management flows the
 * books module needs — the author-level monitored toggle and the
 * quality-profile picker for admins (Readarr assigns profiles per author,
 * #45). Books have no manual-identify flow: OpenLibrary author matching
 * happens during library import (#175), so there is no identify button
 * here. Release search is the shared panel (#140) over the books endpoint.
 */
export default function AuthorDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const detail = useQuery({
    queryKey: ['books', 'library', id],
    queryFn: () => api.bookAuthorDetail(id ?? ''),
    enabled: id !== undefined,
  });
  usePageTitle(detail.data?.author.name ?? 'Author');

  return (
    <div className="space-y-8">
      <BackToList to="/books">Back to books</BackToList>

      <DetailStatus query={detail} noun="author" />

      {detail.data && <AuthorDetailBody detail={detail.data} isAdmin={user?.role === 'admin'} />}
    </div>
  );
}

/**
 * The loaded page. Mounts only with data in hand, so every hook below runs
 * unconditionally and the DTO is a plain prop — the same posture as the
 * album detail body (#42).
 */
function AuthorDetailBody({
  detail,
  isAdmin,
}: {
  detail: BookLibraryDetailDto;
  isAdmin: boolean;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  function invalidateBooks() {
    // The grid and the detail share the ['books', 'library'] prefix — one
    // invalidation refreshes both (the monitored dot vanishes from the grid).
    return queryClient.invalidateQueries({ queryKey: ['books', 'library'] });
  }

  const showError = (error: unknown) =>
    setActionError(error === null ? null : manageErrorText(t, error));

  return (
    <>
      <DetailHeader
        title={detail.author.name}
        monitored={detail.author.monitored}
        badges={<MonitoredDot monitored={detail.author.monitored} />}
        // Book rows carry no media-server artwork — #172 is music-only.
        artwork={
          <ArtworkImage
            src={null}
            name={detail.author.name}
            fallbackClassName="flex aspect-square items-center justify-center bg-zinc-800/60 text-5xl font-bold text-zinc-600"
            imageClassName="aspect-square w-full object-cover"
          />
        }
      >
        <p className="text-sm text-zinc-500">
          {detail.books.length} book{detail.books.length === 1 ? '' : 's'}
        </p>
        {detail.author.authorKey !== null && (
          <p className="font-mono text-xs text-zinc-600 wrap-anywhere">
            OpenLibrary {detail.author.authorKey}
          </p>
        )}
        {detail.author.path !== null && (
          <p className="font-mono text-xs text-zinc-600 wrap-anywhere">{detail.author.path}</p>
        )}

        {isAdmin && (
          <ControlRow>
            <QualityProfileSelect
              profileId={detail.author.qualityProfileId}
              queryKey="book-quality-profiles"
              load={api.bookQualityProfiles}
              save={(profileId) => api.setAuthorQualityProfile(detail.author.id, profileId)}
              onSaved={invalidateBooks}
              onError={showError}
            />
            <MonitoredSwitch
              monitored={detail.author.monitored}
              save={(monitored) => api.setAuthorMonitored(detail.author.id, monitored)}
              onSaved={invalidateBooks}
              onError={showError}
            />
          </ControlRow>
        )}

        {actionError !== null && <ErrorMessage>{actionError}</ErrorMessage>}
      </DetailHeader>

      <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Books</h2>
          <span className="rounded-full bg-zinc-700/40 px-2 py-0.5 text-xs font-medium text-zinc-300">
            {detail.books.length}
          </span>
        </div>
        {detail.books.length === 0 ? (
          <p className="text-sm text-zinc-500">
            No books tracked yet — import the book library to fill this author in.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-800">
            {detail.books.map((book) => (
              <BookRow key={book.id} book={book} />
            ))}
          </ul>
        )}
      </section>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <ReleaseSearchPanel
          initialQuery={detail.author.name}
          hint={t('releases.hints.book', { query: detail.author.name })}
          search={(q) => api.bookReleasesSearch(q)}
        />
      </div>
    </>
  );
}

/**
 * One book row (#46): title + year linking to the book detail, plus the
 * monitored dot. Unmonitored books dim like the author card does.
 */
function BookRow({ book }: { book: BookDto }) {
  return (
    <li className={`flex items-baseline gap-3 py-2.5 text-sm ${book.monitored ? '' : 'opacity-60'}`}>
      <TitleLink
        to={`/books/books/${book.id}`}
        className="flex-1 truncate text-zinc-200 transition hover:text-zinc-100"
      >
        {book.title}
      </TitleLink>
      {book.year !== null && <span className="shrink-0 font-mono text-xs text-zinc-500">{book.year}</span>}
      <MonitoredDot monitored={book.monitored} />
    </li>
  );
}
