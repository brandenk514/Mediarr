import { useEffect } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import type { DiscoverTitleDetailDto } from '@mediarr/shared';
import { RequestButton } from '../components/RequestButton';
import { SeasonList } from '../components/SeasonList';
import { TitleExtras } from '../components/TitleExtras';
import { TitlePopUp } from '../components/TitlePopUp';
import { WatchlistButton } from '../components/WatchlistButton';
import { dateText } from '../lib/dates';
import {
  comingOn,
  isUnconfigured,
  scoreText,
  statusText,
  useDiscoverTitle,
  useShownTypes,
  yearOf,
  type VideoType,
} from '../lib/discover';
import { useTitleRequest } from '../lib/requests';
import { kindText, titleAddress } from '../lib/titles';

function runtimeText(t: TFunction, total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (hours === 0) return t('discover.detail.minutes', { minutes });
  return minutes === 0
    ? t('discover.detail.hours', { hours })
    : t('discover.detail.hoursMinutes', { hours, minutes });
}

function facts(t: TFunction, language: string, title: DiscoverTitleDetailDto): (string | null)[] {
  const { type, genres, runtimeMinutes, seasonCount, score } = title;
  const coming = comingOn(title);
  const date = coming && dateText(coming, language);
  return [
    kindText(t, type, yearOf(title)),
    date && (type === 'movie' ? t('discover.detail.out', { date }) : t('discover.detail.starts', { date })),
    genres.map(({ name }) => name).join(', ') || null,
    runtimeMinutes === null ? null : runtimeText(t, runtimeMinutes),
    seasonCount ? t('series.seasons', { count: seasonCount }) : null,
    score === null ? null : t('discover.detail.scored', { score: scoreText(score, language) }),
  ];
}

/** The pop-up of a title that is not in the library, at /discover/movie/:id and /discover/series/:id (#342). */
export default function DiscoverTitle({
  type,
  onUnknown,
}: {
  type: VideoType;
  onUnknown: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const { state } = useLocation() as { state: unknown };
  const detail = useDiscoverTitle(type, id);
  // What was loaded before can name a library title that has another match by
  // now, so only a fresh answer may lead there.
  const isFresh = detail.isFetchedAfterMount && detail.isSuccess;
  const title = isFresh || detail.data?.libraryId === null ? detail.data : undefined;

  const { requestedText } = useTitleRequest(title);

  const isHidden = useShownTypes()?.includes(type) === false;
  useEffect(() => {
    if (isHidden) onUnknown();
  }, [isHidden, onUnknown]);
  if (isHidden) return null;
  // It has been added since, or somebody sent this address.
  if (title && title.libraryId !== null) {
    return <Navigate to={titleAddress(type, title.libraryId)} state={state} replace />;
  }

  return (
    <TitlePopUp
      key={`${type} ${id}`}
      kind={kindText(t, type, null)}
      title={
        title && {
          title: title.title,
          artwork: title.backdropUrlLarge,
          poster: title.posterUrl,
          trailerUrl: title.trailerUrl,
          action: <RequestButton title={title} look="main" />,
          marks: <WatchlistButton title={title} />,
          status: requestedText ?? statusText(t, title.status),
          overview: title.overview,
          facts: facts(t, i18n.language, title),
        }
      }
      query={detail}
      loadingText={t('discover.detail.loading')}
      errorText={isUnconfigured(detail.error) ? t('discover.noKey') : t('discover.detail.error')}
      onUnknown={onUnknown}
    >
      {title && <SeasonList seriesId={title.tmdbId} seasons={title.seasons} />}
      {title && <TitleExtras title={title} />}
    </TitlePopUp>
  );
}
