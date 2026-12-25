import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MovieLibraryDetailDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { qualityBadgeText } from '../lib/media-helpers';
import { grabErrorText, releaseGrabFields, type GrabErrorLabels } from '../lib/grab-helpers';
import { GrabHistory } from '../components/GrabHistory';
import { movieIdentifyConfirmLabel, movieManagementErrorText } from './movie-helpers';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';
import { DetailStatus } from '../components/DetailPage';
import { MonitoredButton, QualityProfileSelect } from '../components/ManagementControls';
import { TmdbMatchButton, TmdbMatchPanel } from '../components/TmdbMatchPanel';
import { VideoHeader } from '../components/VideoHeader';
import { useTmdbMatch } from '../lib/tmdb-match';
import { ErrorMessage } from '../components/Message';
import { BackToList } from '../components/ListLink';
import { usePageTitle } from '../lib/page-title';

const grabErrorLabels: GrabErrorLabels = { module: 'Movies', scope: 'movie' };

/**
 * Movie detail page (issue #38): the metadata header and the management
 * flows that make the Movies module usable end-to-end — the movie-level
 * monitored toggle and quality-profile picker for admins, plus the manual
 * TMDB identify flow. Movies are flat, so there is no seasons tree and no
 * replacement purge (#131): replacing a wrong match simply swaps the id and
 * the new match's metadata arrives on the next metadata refresh. Release
 * search is the shared panel (#140) over the movie endpoint; the
 * acquisition half (#145) wires its grab button for admins and renders the
 * movie's grab history beneath it.
 */
export default function MovieDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const detail = useQuery({
    queryKey: ['movies', 'library', id],
    queryFn: () => api.movieLibraryDetail(id ?? ''),
    enabled: id !== undefined,
  });
  usePageTitle(detail.data?.title ?? 'Movie');

  return (
    <div className="space-y-8">
      <BackToList to="/movies">Back to movies</BackToList>

      <DetailStatus query={detail} noun="movie" />

      {detail.data && (
        <MovieDetailBody
          key={detail.data.id}
          detail={detail.data}
          isAdmin={user?.role === 'admin'}
        />
      )}
    </div>
  );
}

/**
 * The loaded page. Mounts only with data in hand, so every hook below runs
 * unconditionally and the DTO is a plain prop — no narrowing acrobatics in
 * the mutation callbacks (same posture as the series detail body).
 */
function MovieDetailBody({ detail, isAdmin }: { detail: MovieLibraryDetailDto; isAdmin: boolean }) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  // The movie's grab history (#145) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabs = useQuery({
    queryKey: ['movies', 'grabs', detail.id],
    queryFn: () => api.movieGrabs(detail.id),
    enabled: isAdmin,
  });

  function invalidateMovies() {
    // The grid and the detail share the ['movies', 'library'] prefix — one
    // invalidation refreshes both (the identify pill vanishes from the grid).
    void queryClient.invalidateQueries({ queryKey: ['movies', 'library'] });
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
    onIdentified: invalidateMovies,
  });

  return (
    <>
      <VideoHeader
        item={detail}
        badge={qualityBadgeText(detail.quality)}
        meta={[
          detail.year === null ? null : String(detail.year),
          detail.collectionName === null ? null : `Collection: ${detail.collectionName}`,
        ]}
        files={detail.filePath === null ? 'No file' : 'Has file'}
      >
        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <MonitoredButton
              monitored={detail.monitored}
              save={(monitored) => api.setMovieMonitored(detail.id, monitored)}
              onSaved={invalidateMovies}
              onError={showError}
            />
            <QualityProfileSelect
              profileId={detail.qualityProfileId}
              queryKey="movie-quality-profiles"
              load={api.movieQualityProfiles}
              save={(profileId) => api.setMovieQualityProfile(detail.id, profileId)}
              onSaved={invalidateMovies}
              onError={showError}
            />
            <TmdbMatchButton match={match} />
          </div>
        )}

        {actionError !== null && <ErrorMessage>{actionError}</ErrorMessage>}
      </VideoHeader>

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
    </>
  );
}
