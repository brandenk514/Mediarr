import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TvSeriesSummaryDto } from '@mediarr/shared';
import { useGetAllButton } from '../components/GetButton';
import { GrabHistory } from '../components/GrabHistory';
import { ControlRow, MonitoredSwitch, QualityProfileSelect } from '../components/ManagementControls';
import { ErrorMessage, SuccessMessage } from '../components/Message';
import { RemoveTitleButton } from '../components/RemoveTitle';
import { TmdbMatchButton, TmdbMatchPanel } from '../components/TmdbMatchPanel';
import { api } from '../lib/api';
import { refreshLibraryStatus } from '../lib/discover';
import { manageErrorText } from '../lib/error-text';
import { releaseGrabFields } from '../lib/grab-helpers';
import { refreshProgress } from '../lib/progress';
import { useTmdbMatch } from '../lib/tmdb-match';
import { TitleFiles } from '../components/TitleFiles';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';

/**
 * What an admin can do with a series, and the release search that every user
 * has (#592). Replacing a wrong match also removes the episodes it brought in,
 * so it asks first and says what it did (#132).
 */
export function TvSeriesManage({
  series,
  isAdmin,
  children,
}: {
  series: TvSeriesSummaryDto;
  isAdmin: boolean;
  /** The series' details, between its controls and the release search. */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const missing = series.seasons.reduce((sum, season) => sum + season.missing, 0);
  const getAll = useGetAllButton(
    'tv',
    { seriesId: series.id },
    t('get.missing', { count: missing }),
  );
  const [matchNotice, setMatchNotice] = useState<string | null>(null);

  // The series' grab history (#29) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabs = useQuery({
    queryKey: ['tv', 'grabs', series.id],
    queryFn: () => api.tvSeriesGrabs(series.id),
    enabled: isAdmin,
  });

  function refreshSeries() {
    // The series with its seasons, and whichever page is showing below its pop-up.
    void refreshProgress(queryClient);
    void queryClient.invalidateQueries({ queryKey: ['calendar'] });
    void queryClient.invalidateQueries({ queryKey: ['search'] });
    void refreshLibraryStatus(queryClient);
    return queryClient.invalidateQueries({ queryKey: ['tv'] });
  }

  const showError = (error: unknown) =>
    setActionError(error === null ? null : manageErrorText(t, error));

  const match = useTmdbMatch({
    title: series.title,
    tmdbId: series.tmdbId,
    search: api.tvMetadataSearch,
    identify: (tmdbId, mode) =>
      api.identifySeriesTmdbId(series.id, tmdbId, mode === 'replace' ? true : undefined),
    onStart: () => {
      setActionError(null);
      setMatchNotice(null);
    },
    onIdentified: ({ purged, retained }) => {
      const parts = [t('manage.match.saved')];
      // Only a replacement moves episodes.
      if (purged > 0) parts.push(t('series.match.removed', { count: purged }));
      if (retained > 0) parts.push(t('series.match.kept', { count: retained }));
      setMatchNotice(parts.join(' '));
      void refreshSeries();
    },
  });

  return (
    <>
      {isAdmin && (
        <ControlRow>
          <QualityProfileSelect
            profileId={series.qualityProfileId}
            queryKey="quality-profiles"
            load={api.qualityProfiles}
            save={(profileId) => api.setSeriesQualityProfile(series.id, profileId)}
            onSaved={refreshSeries}
            onError={showError}
          />
          <MonitoredSwitch
            monitored={series.monitored}
            save={(monitored) => api.setSeriesMonitored(series.id, monitored)}
            onSaved={refreshSeries}
            onError={showError}
          />
          <TmdbMatchButton match={match} />
          {missing > 0 && getAll.button}
          <RemoveTitleButton
            module="tv"
            id={series.id}
            name={series.title}
            remove={api.removeSeries}
          />
        </ControlRow>
      )}
      {missing > 0 && getAll.note}
      {actionError !== null && <ErrorMessage className="text-base">{actionError}</ErrorMessage>}
      {matchNotice !== null && <SuccessMessage className="text-base">{matchNotice}</SuccessMessage>}

      {isAdmin && (
        <TmdbMatchPanel
          match={match}
          question={t('series.match.question')}
          note={t('series.match.note')}
          confirmNote={t('series.match.confirmNote')}
          hitDate={(hit) => hit.firstAiredAt}
        />
      )}
      {children}
      {isAdmin && <TitleFiles module="tv" titleId={series.id} />}

      <ReleaseSearchPanel
        initialQuery={series.title}
        hint={t('releases.hints.episode', { title: series.title })}
        search={(q) => api.tvReleasesSearch(q, series.id)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.tvGrabRelease({
                    ...releaseGrabFields(release),
                    seriesId: series.id,
                  }),
                onGrabbed: () => {
                  void queryClient.invalidateQueries({
                    queryKey: ['tv', 'grabs', series.id],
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
