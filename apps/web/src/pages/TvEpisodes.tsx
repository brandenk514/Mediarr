import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type {
  ProgressEpisodeDto,
  ProgressSeriesDto,
  TvSeasonSummaryDto,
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
import { episodeToMark, seasonToMark, usePlayedButton } from '../lib/marks';
import { qualityBadgeText } from '../lib/media-helpers';
import { timeLeftText } from '../lib/play-time';
import { useIsCovered } from '../lib/pop-up';

/** How many episodes show at first, and how many more are not worth a button. */
const FIRST_EPISODES = 10;
const FEW_MORE = 3;
/**
 * What the pop-up has just loaded is not loaded again for its tab. Whatever
 * changes progress in here goes through `refreshProgress`, which counts anyway.
 */
const FRESH_MS = 10_000;

function useSeriesProgressQuery(seriesId: string) {
  return useQuery({
    queryKey: ['progress', 'series', seriesId],
    queryFn: () => api.seriesProgress(seriesId),
    staleTime: FRESH_MS,
  });
}

/** What the user watched of a series; undefined until it is known. */
export function useSeriesProgress(seriesId: string): ProgressSeriesDto | undefined {
  return useSeriesProgressQuery(seriesId).data;
}

/** The specials come last. */
export function seasonsInOrder({ seasons }: TvSeriesSummaryDto): TvSeasonSummaryDto[] {
  return [
    ...seasons.filter(({ seasonNumber }) => seasonNumber !== 0),
    ...seasons.filter(({ seasonNumber }) => seasonNumber === 0),
  ];
}

/** Whether the user is in the middle of an episode. */
export function isStarted(progress: ProgressSeriesDto | undefined, episodeId: string): boolean {
  const state = progress?.episodes.find((episode) => episode.episodeId === episodeId);
  return state !== undefined && state.positionMs !== null;
}

export function seasonName(t: TFunction, number: number): string {
  return number === 0 ? t('series.episodes.specials') : t('series.episodes.season', { number });
}

/** Where the episode stands, with its date and quality. */
export function episodeFacts(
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

/** Marks every episode of a season that has a file (#612). */
function SeasonMark({
  series,
  seasonNumber,
  episodes,
}: {
  series: TvSeriesSummaryDto;
  seasonNumber: number;
  episodes: TvSeriesSeasonEpisodeDto[];
}) {
  const { t } = useTranslation();
  const progress = useSeriesProgress(series.id);
  const states = new Map(progress?.episodes.map((state) => [state.episodeId, state]));
  const withFile = episodes.filter(({ state }) => state === 'inLibrary');
  const isDone = withFile.every(({ episodeId }) => {
    const own = states.get(episodeId);
    return own?.played === true && own.positionMs === null;
  });
  const played = usePlayedButton(
    seasonToMark(series.id, seasonNumber),
    { name: seasonName(t, seasonNumber), played: isDone, markId: `${series.id} ${seasonNumber}` },
  );
  if (progress === undefined || withFile.length === 0) return null;
  return (
    <Button {...played}>
      <CheckIcon />
      {isDone ? t('marks.markSeasonUnplayed') : t('marks.markSeasonPlayed')}
    </Button>
  );
}

/** A long season shows a few at first: its start, or where the user is. */
function SeasonEpisodes({
  episodes,
  series,
  currentId,
}: {
  episodes: TvSeriesSeasonEpisodeDto[];
  series: TvSeriesSummaryDto;
  /** The episode that must be among them, if it is one of this season. */
  currentId: string | null;
}) {
  const { t } = useTranslation();
  const [showsEarlier, setShowsEarlier] = useState(false);
  const [showsMore, setShowsMore] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const toFocus = useRef<number | null>(null);

  const { length } = episodes;
  const current = episodes.findIndex(({ episodeId }) => episodeId === currentId);
  // Stays as it is while the user goes on to other episodes.
  const [start] = useState(() =>
    length > FIRST_EPISODES + FEW_MORE && current >= FIRST_EPISODES
      ? Math.min(current - 1, length - FIRST_EPISODES)
      : 0,
  );
  const from = showsEarlier ? 0 : current === -1 ? start : Math.min(start, current);
  const shortEnd = Math.max(start + FIRST_EPISODES, current + 1);
  const to = showsMore || length - shortEnd <= FEW_MORE ? length : shortEnd;

  // The button is gone after its click, so the first new episode takes the focus.
  useEffect(() => {
    if (toFocus.current === null) return;
    const next = listRef.current?.children.item(toFocus.current);
    toFocus.current = null;
    if (next instanceof HTMLElement) next.focus({ preventScroll: true });
  }, [showsEarlier, showsMore]);

  return (
    <>
      {from > 0 && (
        <Button
          className="w-full"
          onClick={() => {
            toFocus.current = 0;
            setShowsEarlier(true);
          }}
        >
          {t('series.episodes.showEarlier')}
        </Button>
      )}
      <ul ref={listRef}>
        {episodes.slice(from, to).map((episode) => (
          <EpisodeRow key={episode.episodeId} episode={episode} series={series} />
        ))}
      </ul>
      {to < length && (
        <Button
          className="mt-3 w-full"
          onClick={() => {
            toFocus.current = to - from;
            setShowsMore(true);
          }}
        >
          {t('series.episodes.showMore')}
        </Button>
      )}
    </>
  );
}

/**
 * Where the user is in the series, for what the tab opens on (#612); undefined
 * until that is known. It does not move when they mark episodes, only while they
 * watch: the list must not change under their hands.
 */
function useOpenedOn(seriesId: string): { episode: ProgressEpisodeDto | null } | undefined {
  const isCovered = useIsCovered();
  const { data, isStale, isFetchedAfterMount } = useSeriesProgressQuery(seriesId);
  const [opened, setOpened] = useState<{ episode: ProgressEpisodeDto | null }>();
  // An old answer from before the user went on would open where they were then.
  const isKnown = !isStale || isFetchedAfterMount;
  const episode = data?.current ?? null;
  const hasMoved = isCovered && episode !== null && episode.id !== opened?.episode?.id;
  if (isKnown && (opened === undefined || hasMoved)) setOpened({ episode });
  return opened;
}

/** The Episodes tab of a series (#590): one season at a time, loaded when it is picked. */
export function TvEpisodes({
  series,
  picked,
  onPick,
}: {
  series: TvSeriesSummaryDto;
  /** The season the user chose; until then, the one they are in shows, or else the newest. */
  picked: number | null;
  onPick: (seasonNumber: number) => void;
}) {
  const { t } = useTranslation();
  const seasons = seasonsInOrder(series);
  const opened = useOpenedOn(series.id);
  const find = (number: number | null | undefined) =>
    seasons.find(({ seasonNumber }) => seasonNumber === number);
  // Replacing a wrong match can remove the picked season.
  const season = find(picked) ?? find(opened?.episode?.seasonNumber) ?? find(series.newestSeason);
  const isReady = picked !== null || opened !== undefined;
  const seasonNumber = season?.seasonNumber ?? 0;
  const query = useQuery({
    queryKey: ['tv', 'series', series.id, 'season', seasonNumber],
    queryFn: () => api.tvSeriesSeason(series.id, seasonNumber),
    enabled: season !== undefined && isReady,
  });

  if (season === undefined) return <EmptyState>{t('series.episodes.empty')}</EmptyState>;
  if (!isReady) {
    return (
      <div className="min-h-dvh">
        <LoadingState>{t('series.episodes.loading')}</LoadingState>
      </div>
    );
  }

  const counts = [t('series.episodes.count', { count: season.episodes })];
  if (season.missing > 0) counts.push(t('series.episodes.missingCount', { count: season.missing }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-2.5">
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
          {query.data && (
            <SeasonMark
              key={seasonNumber}
              series={series}
              seasonNumber={seasonNumber}
              episodes={query.data.episodes}
            />
          )}
        </div>
        <p className="text-[15px] text-ink-muted">{counts.join(' · ')}</p>
      </div>
      {query.data ? (
        <SeasonEpisodes
          key={seasonNumber}
          episodes={query.data.episodes}
          series={series}
          currentId={opened?.episode?.id ?? null}
        />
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
