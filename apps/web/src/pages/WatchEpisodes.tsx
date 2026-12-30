import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TvSeriesSeasonEpisodeDto } from '@mediarr/shared';
import { CompactSelect } from '../components/fields';
import { ProgressTrack } from '../components/ProgressBar';
import { ErrorState, LoadingState } from '../components/states';
import { api } from '../lib/api';
import { timeLeftText } from '../lib/play-time';
import type { WatchedTitle } from '../lib/watch';
import { episodeFacts, seasonName, seasonsInOrder, useSeriesProgress } from './TvEpisodes';

const ROW_CLASS = 'flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-left';

type WatchedEpisode = Extract<WatchedTitle, { type: 'episode' }>;

/** The episodes of the series, above their button in the video player (#612). */
export function WatchEpisodes({
  id,
  current,
  onPick,
}: {
  id: string;
  current: WatchedEpisode;
  onPick: (episode: TvSeriesSeasonEpisodeDto) => void;
}) {
  const { t, i18n } = useTranslation();
  const { seriesId } = current;
  const [picked, setPicked] = useState<number | null>(null);
  const seasonNumber = picked ?? current.seasonNumber;
  const series = useQuery({
    queryKey: ['tv', 'series', seriesId],
    queryFn: () => api.tvSeriesSummary(seriesId),
  }).data;
  const season = useQuery({
    queryKey: ['tv', 'series', seriesId, 'season', seasonNumber],
    queryFn: () => api.tvSeriesSeason(seriesId, seasonNumber),
  });
  const progress = useSeriesProgress(seriesId);

  return (
    <section
      id={id}
      aria-label={t('play.episodes')}
      // The arrow keys and space scroll and pick in here, and don't reach the video.
      data-keeps-keys
      className="absolute right-0 bottom-full z-1 mb-3 max-h-[max(calc(100dvh-13rem),min(16rem,calc(100dvh-7rem)))] w-[min(440px,calc(100vw-28px))] overflow-y-auto rounded-[10px] bg-surface px-2.5 py-4 shadow-[0_18px_50px_rgba(0,0,0,.7)]"
    >
      {series && series.seasons.length > 0 && (
        <div className="px-3 pb-2.5">
          <CompactSelect
            label={t('series.episodes.seasonPicker')}
            value={seasonNumber}
            onChange={(event) => setPicked(Number(event.target.value))}
          >
            {seasonsInOrder(series).map(({ seasonNumber: number }) => (
              <option key={number} value={number}>
                {seasonName(t, number)}
              </option>
            ))}
          </CompactSelect>
        </div>
      )}
      {season.data ? (
        <ul>
          {season.data.episodes.map((episode) => {
            const { episodeId, episodeNumber, title, state, canPlay } = episode;
            const own = progress?.episodes.find((one) => one.episodeId === episodeId);
            const isCurrent = episodeId === current.id;
            const facts = isCurrent
              ? t('play.nowPlaying')
              : canPlay
                ? (timeLeftText(t, own) ?? (own?.played ? t('marks.played') : null))
                : state === 'inLibrary'
                  ? t('play.noFile')
                  : episodeFacts(t, i18n.language, episode, own);
            const numbered = t('series.episodes.number', { number: episodeNumber });
            const content = (
              <>
                <span aria-hidden="true" className="w-7 shrink-0 text-center text-ink-soft">
                  {episodeNumber}
                </span>
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="block">
                    {title === null ? (
                      numbered
                    ) : (
                      <>
                        <span className="sr-only">{numbered} </span>
                        {title}
                      </>
                    )}
                  </span>
                  {facts !== null && (
                    <span className="block text-[15px] font-normal text-ink-muted">{facts}</span>
                  )}
                  {!isCurrent && own?.progress != null && (
                    <span className="mt-1.5 block max-w-55">
                      <ProgressTrack percent={own.progress * 100} />
                    </span>
                  )}
                </span>
              </>
            );
            return (
              <li key={episodeId}>
                {canPlay || isCurrent ? (
                  <button
                    type="button"
                    aria-current={isCurrent ? 'true' : undefined}
                    // Only when the list opens: later, the focus is on the choice of season.
                    autoFocus={isCurrent && picked === null}
                    onClick={() => onPick(episode)}
                    className={`${ROW_CLASS} cursor-pointer hover:bg-control focus-visible:-outline-offset-3 ${
                      isCurrent ? 'bg-control font-semibold' : ''
                    }`}
                  >
                    {content}
                  </button>
                ) : (
                  <div className={`${ROW_CLASS} text-ink-muted`}>{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      ) : season.isError ? (
        <ErrorState onRetry={() => void season.refetch()} isRetrying={season.isFetching}>
          {t('series.episodes.error')}
        </ErrorState>
      ) : (
        <LoadingState>{t('series.episodes.loading')}</LoadingState>
      )}
    </section>
  );
}
