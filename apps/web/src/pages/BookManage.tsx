import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BookBookDetailDto } from '@mediarr/shared';
import { GrabHistory } from '../components/GrabHistory';
import { MonitoredButton } from '../components/ManagementControls';
import { ErrorMessage } from '../components/Message';
import { api } from '../lib/api';
import { grabErrorText, releaseGrabFields, type GrabErrorLabels } from '../lib/grab-helpers';
import { bookManagementErrorText } from './book-helpers';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';

const grabErrorLabels: GrabErrorLabels = { module: 'Books', scope: 'book' };

/**
 * What an admin can do with a book, and the release search that every user
 * has: the panels of the old book page, in the pop-up's tab until #592 gives
 * them their new design. The quality profile belongs to the author.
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
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  // "author title" is the shape book indexers answer best.
  const releaseQuery = `${authorName} ${book.title}`;

  // The book's grab history (#176) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabsKey = ['books', 'grabs', book.id];
  const grabs = useQuery({
    queryKey: grabsKey,
    queryFn: () => api.bookGrabs(book.id),
    enabled: isAdmin,
  });

  function refresh() {
    // The book, and whichever page is showing below its pop-up.
    for (const key of ['books', 'home', 'search']) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }

  return (
    <>
      {isAdmin && (
        <div className="flex flex-wrap items-center gap-2">
          <MonitoredButton
            monitored={book.monitored}
            save={(monitored) => api.setBookMonitored(book.id, monitored)}
            onSaved={refresh}
            onError={(error) =>
              setActionError(error === null ? null : bookManagementErrorText(error))
            }
          />
        </div>
      )}
      {actionError !== null && <ErrorMessage>{actionError}</ErrorMessage>}
      {children}

      <ReleaseSearchPanel
        initialQuery={releaseQuery}
        placeholder="Author and title…"
        guidance={`Searches your configured indexers for book releases — e.g. “${releaseQuery} epub”.`}
        search={(q) => api.bookReleasesSearch(q)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.bookGrabRelease({ ...releaseGrabFields(release), bookId: book.id }),
                errorText: (error) => grabErrorText(error, grabErrorLabels),
                onGrabbed: () => {
                  void queryClient.invalidateQueries({ queryKey: grabsKey });
                },
              }
            : undefined
        }
      />

      {isAdmin && <GrabHistory grabs={grabs.data?.grabs} wanted="book" />}
    </>
  );
}
