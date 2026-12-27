import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MusicAlbumDetailDto } from '@mediarr/shared';
import { GrabHistory } from '../components/GrabHistory';
import { MonitoredButton } from '../components/ManagementControls';
import { ErrorMessage } from '../components/Message';
import { api } from '../lib/api';
import { grabErrorText, releaseGrabFields, type GrabErrorLabels } from '../lib/grab-helpers';
import { musicManagementErrorText } from './music-helpers';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';

const grabErrorLabels: GrabErrorLabels = { module: 'Music', scope: 'album' };

/**
 * What an admin can do with an album, and the release search that every user
 * has: the panels of the old album page, in the pop-up's tab until #592 gives
 * them their new design. The quality profile belongs to the artist.
 */
export function AlbumManage({
  detail,
  isAdmin,
  children,
}: {
  detail: MusicAlbumDetailDto;
  isAdmin: boolean;
  /** The album's details, between its controls and the release search. */
  children: ReactNode;
}) {
  const { album, artistName } = detail;
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  // "artist title" is the shape music indexers answer best.
  const releaseQuery = `${artistName} ${album.title}`;

  // The album's grab history (#161) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabsKey = ['music', 'grabs', album.id];
  const grabs = useQuery({
    queryKey: grabsKey,
    queryFn: () => api.musicGrabs(album.id),
    enabled: isAdmin,
  });

  function refresh() {
    // The album, and whichever page is showing below its pop-up.
    for (const key of ['music', 'home', 'search']) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }

  return (
    <>
      {isAdmin && (
        <div className="flex flex-wrap items-center gap-2">
          <MonitoredButton
            monitored={album.monitored}
            save={(monitored) => api.setAlbumMonitored(album.id, monitored)}
            onSaved={refresh}
            onError={(error) =>
              setActionError(error === null ? null : musicManagementErrorText(error))
            }
          />
        </div>
      )}
      {actionError !== null && <ErrorMessage>{actionError}</ErrorMessage>}
      {children}

      <ReleaseSearchPanel
        initialQuery={releaseQuery}
        placeholder="Artist and album…"
        guidance={`Searches your configured indexers for music releases — e.g. “${releaseQuery} flac”.`}
        search={(q) => api.musicReleasesSearch(q)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.musicGrabRelease({ ...releaseGrabFields(release), albumId: album.id }),
                errorText: (error) => grabErrorText(error, grabErrorLabels),
                onGrabbed: () => {
                  void queryClient.invalidateQueries({ queryKey: grabsKey });
                },
              }
            : undefined
        }
      />

      {isAdmin && <GrabHistory grabs={grabs.data?.grabs} wanted="album" />}
    </>
  );
}
