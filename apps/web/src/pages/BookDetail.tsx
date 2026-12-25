import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BookBookDetailDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ArtworkImage } from '../components/ArtworkImage';
import { grabErrorText, releaseGrabFields, type GrabErrorLabels } from '../lib/grab-helpers';
import { GrabHistory } from '../components/GrabHistory';
import { bookManagementErrorText, bookQualityBadgeText } from './book-helpers';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';
import { DetailHeader, DetailStatus } from '../components/DetailPage';
import { MonitoredButton } from '../components/ManagementControls';
import { ErrorMessage } from '../components/Message';
import { MonitoredDot } from '../components/StatusDot';
import { BackToList } from '../components/ListLink';
import { usePageTitle } from '../lib/page-title';

const grabErrorLabels: GrabErrorLabels = { module: 'Books', scope: 'book' };

/**
 * Book detail page (issue #46): the edition list and the book-level
 * monitored toggle for admins (Readarr monitors books too, #45). The
 * release search prefills "author title" — the shape book indexers answer
 * best. Editions carry their stored format badge (#45) or a "No file"
 * pill; the grade is never guessed. The acquisition half (#176) wires the
 * grab button for admins and renders the book's grab history beneath it.
 */
export default function BookDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const detail = useQuery({
    queryKey: ['books', 'books', id],
    queryFn: () => api.bookDetail(id ?? ''),
    enabled: id !== undefined,
  });
  usePageTitle(detail.data?.book.title ?? 'Book');

  // The author name for the back link and the search prefill — shares the
  // author-detail cache with the author page, so navigating from there is
  // free and a direct visit refetches once.
  const authorId = detail.data?.book.authorId;
  const author = useQuery({
    queryKey: ['books', 'library', authorId],
    queryFn: () => api.bookAuthorDetail(authorId ?? ''),
    enabled: authorId !== undefined,
  });

  return (
    <div className="space-y-8">
      {authorId !== undefined ? (
        <Link
          to={`/books/authors/${authorId}`}
          className="inline-block text-sm text-zinc-400 transition hover:text-zinc-200"
        >
          ← Back to the author
        </Link>
      ) : (
        <BackToList to="/books">Back to books</BackToList>
      )}

      <DetailStatus query={detail} noun="book" />

      {detail.data && (
        <BookDetailBody
          detail={detail.data}
          authorName={author.data?.author.name ?? null}
          isAdmin={user?.role === 'admin'}
        />
      )}
    </div>
  );
}

/**
 * The loaded page. Mounts only with data in hand, so every hook below runs
 * unconditionally and the DTO is a plain prop — the same posture as the
 * author and album detail bodies (#42/#46).
 */
function BookDetailBody({
  detail,
  authorName,
  isAdmin,
}: {
  detail: BookBookDetailDto;
  authorName: string | null;
  isAdmin: boolean;
}) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  function invalidateBooks() {
    // The whole ['books'] prefix: this page, the author's book rows and
    // the grid all render the book's monitored state.
    void queryClient.invalidateQueries({ queryKey: ['books'] });
  }

  const showError = (error: unknown) =>
    setActionError(error === null ? null : bookManagementErrorText(error));

  // The book's grab history (#176) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabs = useQuery({
    queryKey: ['books', 'grabs', detail.book.id],
    queryFn: () => api.bookGrabs(detail.book.id),
    enabled: isAdmin,
  });

  const trackedFiles = detail.editions.filter((edition) => edition.filePath !== null).length;

  return (
    <>
      <DetailHeader
        title={detail.book.title}
        monitored={detail.book.monitored}
        badges={<MonitoredDot monitored={detail.book.monitored} />}
        // Book rows carry no media-server artwork — #172 is music-only.
        artwork={
          <ArtworkImage
            src={null}
            name={detail.book.title}
            fallbackClassName="flex aspect-square items-center justify-center bg-zinc-800/60 text-5xl font-bold text-zinc-600"
            imageClassName="aspect-square w-full object-cover"
          />
        }
      >
        <p className="text-sm text-zinc-400">
          {authorName !== null ? (
            <Link
              to={`/books/authors/${detail.book.authorId}`}
              className="transition wrap-anywhere hover:text-zinc-200"
            >
              {authorName}
            </Link>
          ) : (
            'Unknown author'
          )}
          {detail.book.year !== null ? ` · ${detail.book.year}` : ''}
        </p>
        <p className="text-sm text-zinc-500">
          {detail.editions.length} edition{detail.editions.length === 1 ? '' : 's'} ·{' '}
          {trackedFiles === detail.editions.length
            ? 'All files present'
            : `${trackedFiles}/${detail.editions.length} files present`}
        </p>
        {detail.book.workKey !== null && (
          <p className="font-mono text-xs text-zinc-600 wrap-anywhere">OpenLibrary {detail.book.workKey}</p>
        )}

        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <MonitoredButton
              monitored={detail.book.monitored}
              save={(monitored) => api.setBookMonitored(detail.book.id, monitored)}
              onSaved={invalidateBooks}
              onError={showError}
            />
          </div>
        )}

        {actionError !== null && <ErrorMessage>{actionError}</ErrorMessage>}
      </DetailHeader>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-4 text-lg font-semibold">Editions</h2>
        {detail.editions.length === 0 ? (
          <p className="text-sm text-zinc-500">No editions tracked yet.</p>
        ) : (
          <ul className="divide-y divide-zinc-800">
            {detail.editions.map((edition) => {
              const badge = bookQualityBadgeText(edition.quality);
              return (
                <li key={edition.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2.5 text-sm sm:flex-nowrap">
                  <span className="w-32 shrink-0 font-mono text-xs text-zinc-500">
                    {edition.isbn13 ?? edition.isbn10 ?? '—'}
                  </span>
                  <span
                    className="order-last w-full min-w-0 truncate text-zinc-400 sm:order-none sm:w-auto sm:flex-1"
                    title={edition.filePath ?? undefined}
                  >
                    {edition.filePath ?? '—'}
                  </span>
                  {badge !== null ? (
                    <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                      {badge}
                    </span>
                  ) : (
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
                        edition.filePath === null
                          ? 'bg-amber-500/15 text-amber-400'
                          : 'bg-zinc-800 text-zinc-500'
                      }`}
                    >
                      {edition.filePath === null ? 'No file' : 'Ungraded'}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Keyed remount: the panel captures its query on first mount, and
          the author-and-title prefill only exists once the author row
          resolves — the key re-seeds it instead of leaving the stale
          title-only query behind. */}
      <ReleaseSearchPanel
        key={authorName ?? 'author-pending'}
        initialQuery={
          authorName === null ? detail.book.title : `${authorName} ${detail.book.title}`
        }
        placeholder="Author and title…"
        guidance={`Searches your configured indexers for book releases — e.g. “${
          authorName === null ? detail.book.title : `${authorName} ${detail.book.title}`
        } epub”.`}
        search={(q) => api.bookReleasesSearch(q)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.bookGrabRelease({
                    ...releaseGrabFields(release),
                    bookId: detail.book.id,
                  }),
                errorText: (error) => grabErrorText(error, grabErrorLabels),
                onGrabbed: () => {
                  void queryClient.invalidateQueries({
                    queryKey: ['books', 'grabs', detail.book.id],
                  });
                },
              }
            : undefined
        }
      />

      {isAdmin && <GrabHistory grabs={grabs.data?.grabs} wanted="book" />}
    </>
  );
}
