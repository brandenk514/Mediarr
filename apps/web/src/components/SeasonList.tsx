import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DiscoverSeasonDto } from '@mediarr/shared';
import { dateText, utcDayKey } from '../lib/dates';
import { useSeason } from '../lib/discover';
import { DownIcon } from './icons';
import { EmptyState, ErrorState, LoadingState } from './states';
import { TitleSection } from './TitleSection';

function Episodes({ seriesId, seasonNumber }: { seriesId: number; seasonNumber: number }) {
  const { t, i18n } = useTranslation();
  const query = useSeason(seriesId, seasonNumber, true);
  if (!query.data) {
    return query.isError ? (
      <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
        {t('series.episodes.error')}
      </ErrorState>
    ) : (
      <LoadingState>{t('series.episodes.loading')}</LoadingState>
    );
  }
  const { episodes } = query.data;
  if (episodes.length === 0) return <EmptyState>{t('discover.seasons.empty')}</EmptyState>;

  function airText(airDate: string | null): string {
    if (airDate === null) return t('series.episodes.noDate');
    const date = dateText(airDate, i18n.language);
    return airDate > utcDayKey(new Date())
      ? t('series.episodes.airs', { date })
      : t('series.episodes.aired', { date });
  }
  return (
    <ol className="space-y-3">
      {episodes.map(({ episodeNumber, title, airDate }) => {
        const numbered = t('series.episodes.number', { number: episodeNumber });
        return (
          <li key={episodeNumber} className="flex gap-3">
            <span aria-hidden="true" className="w-7 shrink-0 text-center text-ink-soft">
              {episodeNumber}
            </span>
            <div className="min-w-0 wrap-anywhere">
              <p className="font-semibold">
                {title === null ? (
                  numbered
                ) : (
                  <>
                    <span className="sr-only">{numbered} </span>
                    {title}
                  </>
                )}
              </p>
              <p className="text-[15px] text-ink-muted">{airText(airDate)}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Season({ seriesId, season }: { seriesId: number; season: DiscoverSeasonDto }) {
  const { t } = useTranslation();
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const { seasonNumber, episodeCount } = season;
  return (
    <li className="border-b border-line-strong">
      <h4>
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={isOpen ? id : undefined}
          onClick={() => setIsOpen(!isOpen)}
          className="flex min-h-14 w-full cursor-pointer items-center gap-3 rounded-md text-left hover:text-white"
        >
          <span className={`shrink-0 ${isOpen ? 'rotate-180' : ''}`}>
            <DownIcon />
          </span>
          <span className="min-w-0 flex-1 text-[17px] font-semibold">
            {seasonNumber === 0
              ? t('series.episodes.specials')
              : t('series.episodes.season', { number: seasonNumber })}
          </span>{' '}
          {episodeCount !== null && (
            <span className="shrink-0 text-[15px] text-ink-muted">
              {t('series.episodes.count', { count: episodeCount })}
            </span>
          )}
        </button>
      </h4>
      {isOpen && (
        <div id={id} className="pt-1 pb-5">
          <Episodes seriesId={seriesId} seasonNumber={seasonNumber} />
        </div>
      )}
    </li>
  );
}

/** The seasons of a series that is not in the library (#524). Each loads its episodes when it is opened. */
export function SeasonList({ seriesId, seasons }: { seriesId: number; seasons: DiscoverSeasonDto[] }) {
  const { t } = useTranslation();
  if (seasons.length === 0) return null;
  return (
    <TitleSection title={t('series.episodes.title')}>
      <ul>
        {seasons.map((season) => (
          <Season key={season.seasonNumber} seriesId={seriesId} season={season} />
        ))}
      </ul>
    </TitleSection>
  );
}
