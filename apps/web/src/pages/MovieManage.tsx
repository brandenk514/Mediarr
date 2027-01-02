import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { MovieLibraryDetailDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { refreshLibraryStatus } from '../lib/discover';
import { manageErrorText } from '../lib/error-text';
import { releaseGrabFields } from '../lib/grab-helpers';
import { refreshProgress } from '../lib/progress';
import { GrabHistory } from '../components/GrabHistory';
import { TitleFiles } from '../components/TitleFiles';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';
import { ControlRow, MonitoredSwitch, QualityProfileSelect } from '../components/ManagementControls';
import { TmdbMatchButton, TmdbMatchPanel } from '../components/TmdbMatchPanel';
import { useTmdbMatch } from '../lib/tmdb-match';
import { ErrorMessage, SuccessMessage } from '../components/Message';
import { RemoveTitleButton } from '../components/RemoveTitle';

/**
 * What an admin can do with a movie, and the release search that every user
 * has (#592). Movies are flat, so replacing a wrong match swaps the id
 * and nothing else (#131).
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
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [isMatched, setIsMatched] = useState(false);

  // The movie's grab history (#145) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabs = useQuery({
    queryKey: ['movies', 'grabs', detail.id],
    queryFn: () => api.movieGrabs(detail.id),
    enabled: isAdmin,
  });

  function refreshMovies() {
    // The movie, and whichever page is showing below its pop-up.
    void refreshProgress(queryClient);
    void queryClient.invalidateQueries({ queryKey: ['calendar'] });
    void queryClient.invalidateQueries({ queryKey: ['search'] });
    void refreshLibraryStatus(queryClient);
    return queryClient.invalidateQueries({ queryKey: ['movies'] });
  }

  const showError = (error: unknown) =>
    setActionError(error === null ? null : manageErrorText(t, error));

  // Movies are flat, so replacing a match needs no flag on the wire: the
  // panel's confirmation is the only difference from identifying.
  const match = useTmdbMatch({
    title: detail.title,
    tmdbId: detail.tmdbId,
    search: api.movieMetadataSearch,
    identify: (tmdbId) => api.identifyMovieTmdbId(detail.id, tmdbId),
    onStart: () => {
      setActionError(null);
      setIsMatched(false);
    },
    onIdentified: () => {
      setIsMatched(true);
      void refreshMovies();
    },
  });

  return (
    <>
      {isAdmin && (
        <ControlRow>
          <QualityProfileSelect
            profileId={detail.qualityProfileId}
            queryKey="movie-quality-profiles"
            load={api.movieQualityProfiles}
            save={(profileId) => api.setMovieQualityProfile(detail.id, profileId)}
            onSaved={refreshMovies}
            onError={showError}
          />
          <MonitoredSwitch
            monitored={detail.monitored}
            save={(monitored) => api.setMovieMonitored(detail.id, monitored)}
            onSaved={refreshMovies}
            onError={showError}
          />
          <TmdbMatchButton match={match} />
          <RemoveTitleButton
            module="movies"
            id={detail.id}
            name={detail.title}
            remove={api.removeMovie}
          />
        </ControlRow>
      )}
      {actionError !== null && <ErrorMessage className="text-base">{actionError}</ErrorMessage>}
      {isMatched && (
        <SuccessMessage className="text-base">{t('manage.match.saved')}</SuccessMessage>
      )}

      {isAdmin && (
        <TmdbMatchPanel
          match={match}
          question={t('movie.match.question')}
          note={t('movie.match.note')}
          confirmNote={t('movie.match.confirmNote')}
          hitDate={(hit) => hit.releaseDate}
        />
      )}
      {children}
      {isAdmin && <TitleFiles module="movies" titleId={detail.id} />}

      <ReleaseSearchPanel
        initialQuery={detail.title}
        hint={t('releases.hints.quality', { title: detail.title })}
        search={(q) => api.movieReleasesSearch(q, detail.id)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.movieGrabRelease({
                    ...releaseGrabFields(release),
                    movieId: detail.id,
                  }),
                onGrabbed: () => {
                  void queryClient.invalidateQueries({
                    queryKey: ['movies', 'grabs', detail.id],
                  });
                },
              }
            : undefined
        }
      />

      {isAdmin && <GrabHistory query={grabs} />}
    </>
  );
}
