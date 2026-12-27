import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TvSeriesSummaryDto } from '@mediarr/shared';
import { GrabHistory } from '../components/GrabHistory';
import { MonitoredButton, QualityProfileSelect } from '../components/ManagementControls';
import { ErrorMessage, SuccessMessage } from '../components/Message';
import { TmdbMatchButton, TmdbMatchPanel } from '../components/TmdbMatchPanel';
import { api } from '../lib/api';
import { grabErrorText, releaseGrabFields, type GrabErrorLabels } from '../lib/grab-helpers';
import { useTmdbMatch } from '../lib/tmdb-match';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';
import {
  seriesManagementErrorText,
  seriesReplaceConfirmLabel,
  seriesReplaceSummaryLabel,
} from './tv-helpers';

const grabErrorLabels: GrabErrorLabels = { module: 'TV', scope: 'series' };

/**
 * What an admin can do with a series, and the release search that every user
 * has: the panels of the old series page, in the pop-up's tab until #592 gives
 * them their new design. Replacing a wrong match also removes the episodes it
 * brought in, so it asks first and says what it did (#132).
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
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [replaceSummary, setReplaceSummary] = useState<string | null>(null);

  // The series' grab history (#29) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabs = useQuery({
    queryKey: ['tv', 'grabs', series.id],
    queryFn: () => api.tvSeriesGrabs(series.id),
    enabled: isAdmin,
  });

  function refreshSeries() {
    // The series with its seasons, and whichever page is showing below its pop-up.
    for (const key of ['tv', 'home', 'search']) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }

  const showError = (error: unknown) =>
    setActionError(error === null ? null : seriesManagementErrorText(error));

  const match = useTmdbMatch({
    tmdbId: series.tmdbId,
    search: api.tvMetadataSearch,
    identify: (tmdbId, mode) =>
      api.identifySeriesTmdbId(series.id, tmdbId, mode === 'replace' ? true : undefined),
    onStart: () => {
      setActionError(null);
      setReplaceSummary(null);
    },
    onIdentified: (result) => {
      // The summary label is null unless a replacement actually moved
      // episode counts, so identify successes never show one.
      setReplaceSummary(seriesReplaceSummaryLabel(result));
      refreshSeries();
    },
  });

  return (
    <>
      {isAdmin && (
        <div className="flex flex-wrap items-center gap-2">
          <MonitoredButton
            monitored={series.monitored}
            save={(monitored) => api.setSeriesMonitored(series.id, monitored)}
            onSaved={refreshSeries}
            onError={showError}
          />
          <QualityProfileSelect
            profileId={series.qualityProfileId}
            queryKey="quality-profiles"
            load={api.qualityProfiles}
            save={(profileId) => api.setSeriesQualityProfile(series.id, profileId)}
            onSaved={refreshSeries}
            onError={showError}
          />
          <TmdbMatchButton match={match} />
        </div>
      )}
      {actionError !== null && <ErrorMessage>{actionError}</ErrorMessage>}
      {replaceSummary !== null && <SuccessMessage>{replaceSummary}</SuccessMessage>}

      {isAdmin && (
        <TmdbMatchPanel
          match={match}
          intro={{
            identify:
              'Search for the right series and attach it. Episode and metadata details arrive on the next metadata refresh.',
            replace: `Search for the correct series and replace the current match (TMDB ${series.tmdbId ?? '—'}). Provider-created episodes without files are removed; episodes with files are kept. Fresh details arrive on the next metadata refresh.`,
          }}
          placeholder="Series title…"
          errorText={seriesManagementErrorText}
          hitDate={(hit) => hit.firstAiredAt?.slice(0, 4) ?? 'Unknown air date'}
          confirmLabel={seriesReplaceConfirmLabel}
          confirmNote="Episodes created by the provider without files are removed; episodes with files are kept."
        />
      )}
      {children}

      <ReleaseSearchPanel
        initialQuery={series.title}
        placeholder="Series title SxxExx…"
        guidance={`Searches your configured indexers. Edit the query for a specific episode — e.g. “${series.title} S01E02”.`}
        search={(q) => api.tvReleasesSearch(q)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.tvGrabRelease({
                    ...releaseGrabFields(release),
                    seriesId: series.id,
                  }),
                errorText: (error) => grabErrorText(error, grabErrorLabels),
                onGrabbed: () => {
                  void queryClient.invalidateQueries({
                    queryKey: ['tv', 'grabs', series.id],
                  });
                },
              }
            : undefined
        }
      />

      {isAdmin && <GrabHistory grabs={grabs.data?.grabs} wanted="episode" />}
    </>
  );
}
