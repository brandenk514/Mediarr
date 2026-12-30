import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type {
  ProgressSeriesDto,
  TvSeriesSeasonEpisodeDto,
  TvSeriesSummaryDto,
} from '@mediarr/shared';
import { ArtworkImage } from '../components/ArtworkImage';
import { Button } from '../components/Button';
import { CompactSelect } from '../components/fields';
import { useGetButton } from '../components/GetButton';
import { CheckIcon } from '../components/icons';
import { PlayLink } from '../components/PlayLink';
import { INITIAL_CLASS } from '../components/PosterTile';
import { ProgressTrack } from '../components/ProgressBar';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { api } from '../lib/api';
import { dateText } from '../lib/dates';
import { episodeToMark, usePlayedButton } from '../lib/marks';
import { qualityBadgeText } from '../lib/media-helpers';
import { timeLeftText } from '../lib/play-time';

/** How many episodes show at first, and how many more are not worth a button. */
const FIRST_EPISODES = 10;
const FEW_MORE = 3;

/** What the user watched of a series; undefined until it is known. */
export function useSeriesProgress(seriesId: string): ProgressSeriesDto | undefined {
  return useQuery({
    queryKey: ['progress', 'series', seriesId],
    queryFn: () => api.seriesProgress(seriesId),
  }).data;
}

/** Whether the user is in the middle of an episode. */
export function isStarted(progress: ProgressSeriesDto | undefined, episodeId: string): boolean {
  const state = progress?.episodes.find((episode) => episode.episodeId === episodeId);
  return state !== undefined && state.positionMs !== null;
}

function seasonName(t: TFunction, number: number): string {
  return number === 0 ? t('series.episodes.specials') : t('series.episodes.season', { number });
}

/** Where the episode stands, with its date and quality. */
function episodeFacts(
  t: TFunction,
  language: string,
  { state, airDate, quality }: TvSeriesSeasonEpisodeDto,
  progress: ProgressSeriesDto['episodes'][number] | undefined,
): string {
  const date = airDate === null ? null : dateText(airDate, language);
  switch (state) {
    case 'inLibrary':
      return [
        date,
        timeLeftText(t, progress) ??
          (progress?.played ? t('marks.played') : t('title.inLibrary')),
        qualityBadgeText(quality),
      ]
        .filter((part) => part !== null)
        .join(' · ');
    // Both have aired, so they have a date.
    case 'missing':
      return t('series.episodes.missingAired', { date });
    case 'untracked':
      return [t('series.episodes.noFile'), t('series.episodes.aired', { date })].join(' · ');
    case 'notAired':
      return date === null ? t('series.episodes.noDate') : t('series.episodes.airs', { date });
  }
}

function EpisodeRow({
  episode,
  series,
}: {
  episode: TvSeriesSeasonEpisodeDto;
  series: TvSeriesSummaryDto;
}) {
  const { t, i18n } = useTranslation();
  const { episodeNumber, title, state, stillUrl } = episode;
  const numbered = t('series.episodes.number', { number: episodeNumber });
  const get = useGetButton(
    { module: 'tv', id: episode.episodeId, name: title ?? numbered },
    'accent',
  );
  const progress = useSeriesProgress(series.id);
  const own = progress?.episodes.find((one) => one.episodeId === episode.episodeId);
  const isDone = own?.played === true && own.positionMs === null;
  const played = usePlayedButton(
    episodeToMark(episode.episodeId),
    { name: title ?? numbered, played: isDone, keepsFocus: true },
  );
  const inLibrary = state === 'inLibrary';
  const isCurrent = progress?.current?.id === episode.episodeId;
  return (
    <li
      tabIndex={-1}
      // On a phone, the two buttons of an episode go below it.
      className={`flex items-center gap-3 py-3 sm:gap-4 ${inLibrary ? 'max-sm:flex-wrap' : ''} ${
        isCurrent ? '-mx-3 rounded-lg bg-raised px-3' : ''
      }`}
    >
      <span aria-hidden="true" className="w-7 shrink-0 text-center text-lg text-ink-soft">
        {episodeNumber}
      </span>
      <span
        className={`block aspect-video w-24 shrink-0 overflow-hidden rounded-[5px] bg-raised sm:w-28 ${
          inLibrary ? '' : 'brightness-[.62] grayscale-75'
        }`}
      >
        <ArtworkImage
          src={stillUrl}
          name={series.title}
          fallbackClassName={INITIAL_CLASS}
          // Without a picture of its own, the series' artwork.
          fallback={
            <ArtworkImage
              src={series.backdropUrl}
              name={series.title}
              fallbackClassName={INITIAL_CLASS}
            />
          }
        />
      </span>
      <div className="min-w-0 flex-1 basis-32 wrap-anywhere">
        <p className="text-[17px] leading-snug font-semibold">
          {title === null ? (
            numbered
          ) : (
            <>
              <span className="sr-only">{numbered} </span>
              {title}
            </>
          )}
        </p>
        <p className={`text-[15px] ${state === 'missing' ? 'text-problem' : 'text-ink-muted'}`}>
          {episodeFacts(t, i18n.language, episode, own)}
        </p>
        {own?.progress != null && (
          <div className="mt-1.5 max-w-55">
            <ProgressTrack percent={own.progress * 100} />
          </div>
        )}
        {state === 'missing' && get.note}
      </div>
      {state === 'missing' && get.button}
      {inLibrary && (
        <div className="flex items-center gap-3 max-sm:w-full max-sm:justify-end sm:gap-4">
          <button
            type="button"
            title={isDone ? t('marks.markUnplayed') : t('marks.markPlayed')}
            aria-label={
              isDone
                ? t('marks.markUnplayedNamed', { name: title ?? numbered })
                : t('marks.markPlayedNamed', { name: title ?? numbered })
            }
            className={`grid size-11 shrink-0 cursor-pointer place-items-center rounded-full aria-disabled:cursor-default aria-disabled:opacity-60 ${
              isDone ? 'bg-good text-on-accent' : 'bg-control text-ink hover:bg-line-control/50'
            }`}
            {...played}
          >
            <CheckIcon />
          </button>
          <PlayLink
            title={{
              type: 'episode',
              id: episode.episodeId,
              seriesId: series.id,
              seasonNumber: episode.seasonNumber,
            }}
            name={title ?? numbered}
            isStarted={isStarted(progress, episode.episodeId)}
          />
        </div>
      )}
    </li>
  );
}

function SeasonEpisodes({
  episodes,
  series,
}: {
  episodes: TvSeriesSeasonEpisodeDto[];
  series: TvSeriesSummaryDto;
}) {
  const { t } = useTranslation();
  const [showsAll, setShowsAll] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const isLong = episodes.length > FIRST_EPISODES + FEW_MORE;

  // The button is gone after its click, so the first new episode takes the focus.
  useEffect(() => {
    if (!showsAll) return;
    const next = listRef.current?.children.item(FIRST_EPISODES);
    if (next instanceof HTMLElement) next.focus({ preventScroll: true });
  }, [showsAll]);

  return (
    <>
      <ul ref={listRef}>
        {(isLong && !showsAll ? episodes.slice(0, FIRST_EPISODES) : episodes).map((episode) => (
          <EpisodeRow key={episode.episodeId} episode={episode} series={series} />
        ))}
      </ul>
      {isLong && !showsAll && (
        <Button className="mt-3 w-full" onClick={() => setShowsAll(true)}>
          {t('series.episodes.showMore')}
        </Button>
      )}
    </>
  );
}

/** The Episodes tab of a series (#590): one season at a time, loaded when it is picked. */
export function TvEpisodes({
  series,
  picked,
  onPick,
}: {
  series: TvSeriesSummaryDto;
  /** The season the user chose; until then, the newest one shows. */
  picked: number | null;
  onPick: (seasonNumber: number) => void;
}) {
  const { t } = useTranslation();
  // The specials come last. Replacing a wrong match can remove the picked season.
  const seasons = [
    ...series.seasons.filter(({ seasonNumber }) => seasonNumber !== 0),
    ...series.seasons.filter(({ seasonNumber }) => seasonNumber === 0),
  ];
  const season =
    seasons.find(({ seasonNumber }) => seasonNumber === picked) ??
    seasons.find(({ seasonNumber }) => seasonNumber === series.newestSeason);
  const seasonNumber = season?.seasonNumber ?? 0;
  const query = useQuery({
    queryKey: ['tv', 'series', series.id, 'season', seasonNumber],
    queryFn: () => api.tvSeriesSeason(series.id, seasonNumber),
    enabled: season !== undefined,
  });

  if (season === undefined) return <EmptyState>{t('series.episodes.empty')}</EmptyState>;

  const counts = [t('series.episodes.count', { count: season.episodes })];
  if (season.missing > 0) counts.push(t('series.episodes.missingCount', { count: season.missing }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <CompactSelect
          label={t('series.episodes.seasonPicker')}
          value={seasonNumber}
          onChange={(event) => onPick(Number(event.target.value))}
        >
          {seasons.map(({ seasonNumber: number }) => (
            <option key={number} value={number}>
              {seasonName(t, number)}
            </option>
          ))}
        </CompactSelect>
        <p className="text-[15px] text-ink-muted">{counts.join(' · ')}</p>
      </div>
      {query.data ? (
        <SeasonEpisodes key={seasonNumber} episodes={query.data.episodes} series={series} />
      ) : (
        // As tall as a screen, so that picking a season doesn't scroll the pop-up.
        <div className="min-h-dvh">
          {query.isError ? (
            <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
              {t('series.episodes.error')}
            </ErrorState>
          ) : (
            <LoadingState>{t('series.episodes.loading')}</LoadingState>
          )}
        </div>
      )}
    </div>
  );
}
