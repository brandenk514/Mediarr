import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { BookBookDetailDto } from '@mediarr/shared';
import { GrabHistory } from '../components/GrabHistory';
import { ControlRow, MonitoredSwitch } from '../components/ManagementControls';
import { ErrorMessage } from '../components/Message';
import { api } from '../lib/api';
import { manageErrorText } from '../lib/error-text';
import { releaseGrabFields } from '../lib/grab-helpers';
import { TitleFiles } from '../components/TitleFiles';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';

/**
 * What an admin can do with a book, and the release search that every user
 * has (#592). The quality profile belongs to the author.
 */
export function BookManage({
  detail,
  isAdmin,
  children,
}: {
  detail: BookBookDetailDto;
  isAdmin: boolean;
  /** The book's details, between its controls and the release search. */
  children: ReactNode;
}) {
  const { book, authorName } = detail;
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  // "author title" is the shape book indexers answer best.
  const releaseQuery = `${authorName} ${book.title}`;

  // The book's grab history (#176) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabsKey = { queryKey: ['books', 'grabs', book.id] };
  const grabs = useQuery({
    ...grabsKey,
    queryFn: () => api.bookGrabs(book.id),
    enabled: isAdmin,
  });

  function refresh() {
    // The book, and whichever page is showing below its pop-up.
    void queryClient.invalidateQueries({ queryKey: ['home'] });
    void queryClient.invalidateQueries({ queryKey: ['calendar'] });
    void queryClient.invalidateQueries({ queryKey: ['search'] });
    return queryClient.invalidateQueries({ queryKey: ['books'] });
  }

  return (
    <>
      {isAdmin && (
        <ControlRow>
          <MonitoredSwitch
            monitored={book.monitored}
            save={(monitored) => api.setBookMonitored(book.id, monitored)}
            onSaved={refresh}
            onError={(error) => setActionError(error === null ? null : manageErrorText(t, error))}
          />
        </ControlRow>
      )}
      {actionError !== null && <ErrorMessage className="text-base">{actionError}</ErrorMessage>}
      {children}
      {isAdmin && <TitleFiles module="books" titleId={book.id} />}

      <ReleaseSearchPanel
        initialQuery={releaseQuery}
        hint={t('releases.hints.book', { query: releaseQuery })}
        search={(q) => api.bookReleasesSearch(q, book.id)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.bookGrabRelease({ ...releaseGrabFields(release), bookId: book.id }),
                onGrabbed: () => {
                  void queryClient.invalidateQueries(grabsKey);
                },
              }
            : undefined
        }
      />

      {isAdmin && <GrabHistory query={grabs} />}
    </>
  );
}
