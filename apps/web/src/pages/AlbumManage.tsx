import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { MusicAlbumDetailDto } from '@mediarr/shared';
import { GrabHistory } from '../components/GrabHistory';
import { ControlRow, MonitoredSwitch } from '../components/ManagementControls';
import { ErrorMessage } from '../components/Message';
import { api } from '../lib/api';
import { manageErrorText } from '../lib/error-text';
import { releaseGrabFields } from '../lib/grab-helpers';
import { TitleFiles } from '../components/TitleFiles';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';

/**
 * What an admin can do with an album, and the release search that every user
 * has (#592). The quality profile belongs to the artist.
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
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  // "artist title" is the shape music indexers answer best.
  const releaseQuery = `${artistName} ${album.title}`;

  // The album's grab history (#161) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabsKey = { queryKey: ['music', 'grabs', album.id] };
  const grabs = useQuery({
    ...grabsKey,
    queryFn: () => api.musicGrabs(album.id),
    enabled: isAdmin,
  });

  function refresh() {
    // The album, and whichever page is showing below its pop-up.
    void queryClient.invalidateQueries({ queryKey: ['home'] });
    void queryClient.invalidateQueries({ queryKey: ['calendar'] });
    void queryClient.invalidateQueries({ queryKey: ['search'] });
    return queryClient.invalidateQueries({ queryKey: ['music'] });
  }

  return (
    <>
      {isAdmin && (
        <ControlRow>
          <MonitoredSwitch
            monitored={album.monitored}
            save={(monitored) => api.setAlbumMonitored(album.id, monitored)}
            onSaved={refresh}
            onError={(error) => setActionError(error === null ? null : manageErrorText(t, error))}
          />
        </ControlRow>
      )}
      {actionError !== null && <ErrorMessage className="text-base">{actionError}</ErrorMessage>}
      {children}
      {isAdmin && <TitleFiles module="music" titleId={album.id} />}

      <ReleaseSearchPanel
        initialQuery={releaseQuery}
        hint={t('releases.hints.music', { query: releaseQuery })}
        search={(q) => api.musicReleasesSearch(q, album.id)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.musicGrabRelease({ ...releaseGrabFields(release), albumId: album.id }),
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
