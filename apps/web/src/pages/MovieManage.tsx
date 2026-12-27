import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MovieLibraryDetailDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { grabErrorText, releaseGrabFields, type GrabErrorLabels } from '../lib/grab-helpers';
import { GrabHistory } from '../components/GrabHistory';
import { movieIdentifyConfirmLabel, movieManagementErrorText } from './movie-helpers';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';
import { MonitoredButton, QualityProfileSelect } from '../components/ManagementControls';
import { TmdbMatchButton, TmdbMatchPanel } from '../components/TmdbMatchPanel';
import { useTmdbMatch } from '../lib/tmdb-match';
import { ErrorMessage } from '../components/Message';

const grabErrorLabels: GrabErrorLabels = { module: 'Movies', scope: 'movie' };

/**
 * What an admin can do with a movie, and the release search that every user
 * has: the panels of the old movie page, in the pop-up's tab until #592 gives
 * them their new design. Movies are flat, so replacing a wrong match swaps
 * the id and nothing else (#131).
 */
export function MovieManage({
  detail,
  isAdmin,
  children,
}: {
  detail: MovieLibraryDetailDto;
  isAdmin: boolean;
  /** The movie's details, between its controls and the release search. */
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  // The movie's grab history (#145) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabs = useQuery({
    queryKey: ['movies', 'grabs', detail.id],
    queryFn: () => api.movieGrabs(detail.id),
    enabled: isAdmin,
  });

  function refreshMovies() {
    // The movie, and whichever page is showing below its pop-up.
    for (const key of ['movies', 'home', 'search']) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }

  const showError = (error: unknown) =>
    setActionError(error === null ? null : movieManagementErrorText(error));

  // Movies are flat, so replacing a match needs no flag on the wire: the
  // panel's confirmation is the only difference from identifying.
  const match = useTmdbMatch({
    tmdbId: detail.tmdbId,
    search: api.movieMetadataSearch,
    identify: (tmdbId) => api.identifyMovieTmdbId(detail.id, tmdbId),
    onStart: () => setActionError(null),
    onIdentified: refreshMovies,
  });

  return (
    <>
      {isAdmin && (
        <div className="flex flex-wrap items-center gap-2">
          <MonitoredButton
            monitored={detail.monitored}
            save={(monitored) => api.setMovieMonitored(detail.id, monitored)}
            onSaved={refreshMovies}
            onError={showError}
          />
          <QualityProfileSelect
            profileId={detail.qualityProfileId}
            queryKey="movie-quality-profiles"
            load={api.movieQualityProfiles}
            save={(profileId) => api.setMovieQualityProfile(detail.id, profileId)}
            onSaved={refreshMovies}
            onError={showError}
          />
          <TmdbMatchButton match={match} />
        </div>
      )}
      {actionError !== null && <ErrorMessage>{actionError}</ErrorMessage>}

      {isAdmin && (
        <TmdbMatchPanel
          match={match}
          intro={{
            identify:
              'Search for the right movie and attach it. Metadata details arrive on the next metadata refresh.',
            replace: `Search for the correct movie and replace the current match (TMDB ${detail.tmdbId ?? '—'}). Fresh details arrive on the next metadata refresh.`,
          }}
          placeholder="Movie title…"
          errorText={movieManagementErrorText}
          hitDate={(hit) => hit.releaseDate?.slice(0, 4) ?? 'Unknown release date'}
          confirmLabel={movieIdentifyConfirmLabel}
        />
      )}
      {children}

      <ReleaseSearchPanel
        initialQuery={detail.title}
        placeholder="Movie title…"
        guidance={`Searches your configured indexers for movie releases — e.g. “${detail.title} 1080p”.`}
        search={(q) => api.movieReleasesSearch(q)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.movieGrabRelease({
                    ...releaseGrabFields(release),
                    movieId: detail.id,
                  }),
                errorText: (error) => grabErrorText(error, grabErrorLabels),
                onGrabbed: () => {
                  void queryClient.invalidateQueries({
                    queryKey: ['movies', 'grabs', detail.id],
                  });
                },
              }
            : undefined
        }
      />

      {isAdmin && <GrabHistory grabs={grabs.data?.grabs} wanted="movie" />}
    </>
  );
}
