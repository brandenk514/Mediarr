import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router-dom';
import type { ProgressSeriesDto, TvSeriesSummaryDto } from '@mediarr/shared';
import { PlayLink } from '../components/PlayLink';
import { Tabs } from '../components/Tabs';
import { TitleDetails } from '../components/TitleDetails';
import { TitleExtras } from '../components/TitleExtras';
import { markTexts, TitleMarks, type MarkState } from '../components/TitleMarks';
import { TitlePopUp } from '../components/TitlePopUp';
import { WatchlistButton } from '../components/WatchlistButton';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateText } from '../lib/dates';
import { qualityBadgeText } from '../lib/media-helpers';
import { timeLeftText } from '../lib/play-time';
import { useTitleExtras } from '../lib/discover';
import { IDENTIFY_PARAM, SEASON_PARAM, kindText } from '../lib/titles';
import { useFollowGets } from '../lib/wanted-gets';
import { isStarted, TvEpisodes, useSeriesProgress } from './TvEpisodes';
import { TvSeriesManage } from './TvSeriesManage';

function seriesMarks(progress: ProgressSeriesDto | undefined): MarkState | undefined {
  if (progress === undefined) return undefined;
  const { hasFile, played, notInterested, episodes } = progress;
  const isStarted = episodes.some(({ positionMs }) => positionMs !== null);
  return { hasFile, played, notInterested, isStarted };
}

/** The episode that Play starts, and how much of it is left. */
function playText(t: TFunction, progress: ProgressSeriesDto | undefined): string | null {
  // Of a series that is played, Play starts over, which says nothing about it.
  if (!progress?.play || (progress.played && progress.current === null)) return null;
  const { id, seasonNumber: season, episodeNumber: episode } = progress.play;
  const state = progress.episodes.find(({ episodeId }) => episodeId === id);
  return [t('play.episode', { season, episode }), timeLeftText(t, state)]
    .filter((part) => part !== null)
    .join(', ');
}

function statusText(
  t: TFunction,
  series: TvSeriesSummaryDto,
  progress: ProgressSeriesDto | undefined,
): string {
  const missing = series.seasons.reduce((sum, season) => sum + season.missing, 0);
  const parts = [series.stats.withFile === 0 ? t('series.noFiles') : t('title.inLibrary')];
  const play = playText(t, progress);
  if (play !== null) parts.unshift(play);
  parts.unshift(...markTexts(t, 'series', seriesMarks(progress)));
  if (missing > 0) parts.push(t('series.missing', { count: missing }));
  if (series.tmdbId === null) parts.push(t('title.needsIdentify'));
  if (!series.monitored) parts.push(t('title.notMonitored'));
  return parts.join(' · ');
}

function seasonsText(t: TFunction, series: TvSeriesSummaryDto): string | null {
  const count = series.seasons.filter(({ seasonNumber }) => seasonNumber !== 0).length;
  return count === 0 ? null : t('series.seasons', { count });
}

/** What Mediarr knows about the series beyond its description. */
function Details({ series }: { series: TvSeriesSummaryDto }) {
  const { t, i18n } = useTranslation();
  const { firstAiredAt, stats } = series;
  const { withFile, total: count } = stats;
  const quality = qualityBadgeText(series.bestQuality);
  return (
    <TitleDetails
      rows={[
        { label: t('series.details.status'), value: series.status },
        { label: t('series.details.network'), value: series.network },
        {
          label: t('series.details.firstAired'),
          value: firstAiredAt === null ? null : dateText(firstAiredAt, i18n.language),
        },
        {
          label: t('series.details.files'),
          value:
            quality === null
              ? t('series.details.filesOf', { withFile, count })
              : t('series.details.filesOfIn', { withFile, count, quality }),
        },
        {
          label: t('title.details.profile'),
          value: series.qualityProfileName ?? t('title.details.defaultProfile'),
        },
        { label: t('title.details.folder'), value: series.path },
        {
          label: t('title.details.match'),
          value: series.tmdbId === null ? t('title.needsIdentify') : t('title.details.matched', { id: String(series.tmdbId) }),
        },
      ]}
    />
  );
}

/** Episodes, and Manage for admins or Details for everyone else. */
function SeriesTabs({ series }: { series: TvSeriesSummaryDto }) {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  const [params] = useSearchParams();
  const [tab, setTab] = useState<'episodes' | 'manage'>(
    isAdmin && series.tmdbId === null && params.has(IDENTIFY_PARAM) ? 'manage' : 'episodes',
  );
  // Kept here, so that it is still picked after a look at the other tab.
  const [season, setSeason] = useState<number | null>(() => {
    const asked = params.get(SEASON_PARAM);
    return asked === null ? null : Number(asked);
  });
  return (
    <Tabs
      label={series.title}
      value={tab}
      onChange={setTab}
      tabs={[
        {
          id: 'episodes',
          label: t('series.episodes.title'),
          content: <TvEpisodes series={series} picked={season} onPick={setSeason} />,
        },
        {
          id: 'manage',
          label: isAdmin ? t('title.manage') : t('title.details.title'),
          // A look at the episodes must not lose a search or what a replacement did.
          keepsState: true,
          content: (
            <div className="space-y-8">
              <TvSeriesManage series={series} isAdmin={isAdmin}>
                <Details series={series} />
              </TvSeriesManage>
            </div>
          ),
        },
      ]}
    />
  );
}

/** The pop-up of one series, at /tv/series/:id (#590). */
export default function TvSeriesDetail({ onUnknown }: { onUnknown: () => void }) {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const detail = useQuery({
    queryKey: ['tv', 'series', id],
    queryFn: () => api.tvSeriesSummary(id),
  });
  const series = detail.data;
  useFollowGets('tv');

  const progress = useSeriesProgress(id);
  const play = progress?.play;
  const marks = seriesMarks(progress);

  const extras = useTitleExtras('series', series?.tmdbId);

  return (
    <TitlePopUp
      key={id}
      kind={t('kinds.series')}
      title={
        series && {
          title: series.title,
          artwork: series.backdropUrlLarge,
          poster: series.posterUrl,
          trailerUrl: extras?.trailerUrl,
          marks: (marks?.hasFile || series.tmdbId !== null) && (
            <>
              {marks?.hasFile && (
                <TitleMarks title={{ type: 'series', id }} name={series.title} state={marks} />
              )}
              {series.tmdbId !== null && (
                <WatchlistButton title={{ type: 'series', tmdbId: series.tmdbId, title: series.title }} />
              )}
            </>
          ),
          action: play && (
            <PlayLink
              title={{
                type: 'episode',
                id: play.id,
                seriesId: id,
                seasonNumber: play.seasonNumber,
              }}
              name={series.title}
              isStarted={isStarted(progress, play.id)}
              look="main"
            />
          ),
          status: statusText(t, series, progress),
          overview: series.overview,
          facts: [
            kindText(
              t,
              'series',
              series.firstAiredAt === null ? null : new Date(series.firstAiredAt).getUTCFullYear(),
            ),
            seasonsText(t, series),
            qualityBadgeText(series.bestQuality),
            series.network,
          ],
        }
      }
      query={detail}
      loadingText={t('series.loading')}
      errorText={t('series.error')}
      onUnknown={onUnknown}
    >
      {series && <SeriesTabs series={series} />}
      {extras && <TitleExtras title={extras} />}
    </TitlePopUp>
  );
}
