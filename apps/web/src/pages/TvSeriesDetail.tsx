import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TvSeriesDetailDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';
import {
  episodeTitleClass,
  formatSeasonEpisode,
  qualityBadgeText,
  seriesFileCountLabel,
  seriesManagementErrorText,
  seriesReplaceConfirmLabel,
  seriesReplaceSummaryLabel,
} from './tv-helpers';
import { grabErrorText, releaseGrabFields, type GrabErrorLabels } from '../lib/grab-helpers';
import { GrabHistory } from '../components/GrabHistory';
import { DetailStatus } from '../components/DetailPage';
import { MonitoredButton, QualityProfileSelect } from '../components/ManagementControls';
import { TmdbMatchButton, TmdbMatchPanel } from '../components/TmdbMatchPanel';
import { VideoHeader } from '../components/VideoHeader';
import { useTmdbMatch } from '../lib/tmdb-match';
import { ErrorMessage, SuccessMessage } from '../components/Message';
import { OnDiskDot } from '../components/StatusDot';
import { BackToList } from '../components/ListLink';
import { usePageTitle } from '../lib/page-title';

const grabErrorLabels: GrabErrorLabels = { module: 'TV', scope: 'series' };

/**
 * Series detail page (issue #125): the metadata header, the seasons→episodes
 * tree, and the management flows that make the TV module usable end-to-end —
 * the series-level monitored toggle and quality-profile picker for admins,
 * plus the manual TMDB identify flow #107 reserved for "a future manual flow
 * with F" and its fix-wrong-match sibling (#132): the same search panel
 * replaces an existing match behind an explicit confirmation. Episode
 * monitoring stays read-only for now. The acquisition half (#29) wires the
 * release search's grab button for admins and renders the series' grab
 * history beneath it.
 */
export default function TvSeriesDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const detail = useQuery({
    queryKey: ['tv', 'series', id],
    queryFn: () => api.tvSeriesDetail(id ?? ''),
    enabled: id !== undefined,
  });
  usePageTitle(detail.data?.title ?? 'Series');

  return (
    <div className="space-y-8">
      <BackToList to="/tv">Back to series</BackToList>

      <DetailStatus query={detail} noun="series" />

      {detail.data && (
        <SeriesDetailBody detail={detail.data} isAdmin={user?.role === 'admin'} />
      )}
    </div>
  );
}

/**
 * The loaded page. Mounts only with data in hand, so every hook below runs
 * unconditionally and the DTO is a plain prop — no narrowing acrobatics in
 * the mutation callbacks.
 */
function SeriesDetailBody({ detail, isAdmin }: { detail: TvSeriesDetailDto; isAdmin: boolean }) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [replaceSummary, setReplaceSummary] = useState<string | null>(null);

  // The series' grab history (#29) — admin-only like the rest of the
  // acquisition surface; a successful grab invalidates it.
  const grabs = useQuery({
    queryKey: ['tv', 'grabs', detail.id],
    queryFn: () => api.tvSeriesGrabs(detail.id),
    enabled: isAdmin,
  });

  function invalidateSeries() {
    // The grid and the detail share the ['tv', 'series'] prefix — one
    // invalidation refreshes both (the identify pill vanishes from the grid).
    void queryClient.invalidateQueries({ queryKey: ['tv', 'series'] });
  }

  const showError = (error: unknown) =>
    setActionError(error === null ? null : seriesManagementErrorText(error));

  const match = useTmdbMatch({
    tmdbId: detail.tmdbId,
    search: api.tvMetadataSearch,
    identify: (tmdbId, mode) =>
      api.identifySeriesTmdbId(detail.id, tmdbId, mode === 'replace' ? true : undefined),
    onStart: () => {
      setActionError(null);
      setReplaceSummary(null);
    },
    onIdentified: (result) => {
      // The summary label is null unless a replacement actually moved
      // episode counts, so identify successes never show one.
      setReplaceSummary(seriesReplaceSummaryLabel(result));
      invalidateSeries();
    },
  });

  return (
    <>
      <VideoHeader
        item={detail}
        badge={qualityBadgeText(detail.bestQuality)}
        meta={[
          detail.status,
          detail.network,
          detail.firstAiredAt === null ? null : `First aired ${detail.firstAiredAt.slice(0, 10)}`,
        ]}
        files={`${seriesFileCountLabel(detail.stats)} files`}
      >
        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <MonitoredButton
              monitored={detail.monitored}
              save={(monitored) => api.setSeriesMonitored(detail.id, monitored)}
              onSaved={invalidateSeries}
              onError={showError}
            />
            <QualityProfileSelect
              profileId={detail.qualityProfileId}
              queryKey="quality-profiles"
              load={api.qualityProfiles}
              save={(profileId) => api.setSeriesQualityProfile(detail.id, profileId)}
              onSaved={invalidateSeries}
              onError={showError}
            />
            <TmdbMatchButton match={match} />
          </div>
        )}

        {actionError !== null && <ErrorMessage>{actionError}</ErrorMessage>}
        {replaceSummary !== null && (
          <SuccessMessage>{replaceSummary}</SuccessMessage>
        )}
      </VideoHeader>

      <ReleaseSearchPanel
        initialQuery={detail.title}
        placeholder="Series title SxxExx…"
        guidance={`Searches your configured indexers. Edit the query for a specific episode — e.g. “${detail.title} S01E02”.`}
        search={(q) => api.tvReleasesSearch(q)}
        grab={
          isAdmin
            ? {
                grab: (release) =>
                  api.tvGrabRelease({
                    ...releaseGrabFields(release),
                    seriesId: detail.id,
                  }),
                errorText: (error) => grabErrorText(error, grabErrorLabels),
                onGrabbed: () => {
                  void queryClient.invalidateQueries({
                    queryKey: ['tv', 'grabs', detail.id],
                  });
                },
              }
            : undefined
        }
      />

      {isAdmin && <GrabHistory grabs={grabs.data?.grabs} wanted="episode" />}

      {isAdmin && (
        <TmdbMatchPanel
          match={match}
          intro={{
            identify:
              'Search for the right series and attach it. Episode and metadata details arrive on the next metadata refresh.',
            replace: `Search for the correct series and replace the current match (TMDB ${detail.tmdbId ?? '—'}). Provider-created episodes without files are removed; episodes with files are kept. Fresh details arrive on the next metadata refresh.`,
          }}
          placeholder="Series title…"
          errorText={seriesManagementErrorText}
          hitDate={(hit) => hit.firstAiredAt?.slice(0, 4) ?? 'Unknown air date'}
          confirmLabel={seriesReplaceConfirmLabel}
          confirmNote="Episodes created by the provider without files are removed; episodes with files are kept."
        />
      )}

      {detail.seasons.length === 0 && (
        <p className="text-sm text-zinc-500">
          No episodes tracked for this series yet — they arrive on the next import
          or metadata refresh.
        </p>
      )}
      {detail.seasons.map((season) => (
        <section
          key={season.seasonNumber}
          className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6"
        >
          <h2 className="mb-3 text-lg font-semibold">Season {season.seasonNumber}</h2>
          <ul className="divide-y divide-zinc-800">
            {season.episodes.map((episode) => {
              const episodeBadge = qualityBadgeText(episode.quality);
              return (
                <li key={episode.episodeId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm sm:flex-nowrap">
                  {episode.stillUrl !== null && (
                    <img
                      src={episode.stillUrl}
                      alt=""
                      loading="lazy"
                      className="aspect-video w-24 shrink-0 rounded border border-zinc-800 object-cover"
                    />
                  )}
                  <span className="w-16 shrink-0 font-mono text-zinc-400">
                    {formatSeasonEpisode(episode.seasonNumber, episode.episodeNumber)}
                  </span>
                  <span className={episodeTitleClass}>
                    {episode.title ?? 'Unknown title'}
                  </span>
                  <span className="w-24 shrink-0 text-zinc-500">
                    {episode.airDate === null ? '—' : episode.airDate.slice(0, 10)}
                  </span>
                  {episodeBadge !== null && (
                    <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                      {episodeBadge}
                    </span>
                  )}
                  <OnDiskDot hasFile={episode.hasFile} />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}
