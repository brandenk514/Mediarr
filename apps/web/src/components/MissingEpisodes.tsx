import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TvMissingEpisodeDto, TvUpgradeCandidateDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { dateText } from '../lib/dates';
import { ROWS_PAGE_SIZE, usePagedList } from '../lib/paged-list';
import { seasonAddress } from '../lib/titles';
import { useGetAllButton } from './GetButton';
import { WantedList, WantedRow } from './WantedList';

/** One episode, with the artwork of its series. Opens the series at its season. */
export function EpisodeRow({
  episode,
  detail,
  upgrade,
}: {
  episode: TvMissingEpisodeDto | TvUpgradeCandidateDto;
  detail: string;
  upgrade?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <WantedRow
      title={episode.title ?? t('series.episodes.number', { number: episode.episodeNumber })}
      detail={detail}
      to={seasonAddress(episode.seriesId, episode.seasonNumber)}
      artwork={episode.seriesBackdropUrl}
      poster={episode.seriesPosterUrl}
      artworkName={episode.seriesTitle}
      get={{ module: 'tv', id: episode.episodeId, upgrade }}
    />
  );
}

/** The episodes that aired without a file, for the search and page in the address. */
export function MissingEpisodes({
  title,
  search,
}: {
  /** The heading, with the number of episodes once that is known and not zero. */
  title: (total: number | undefined) => string;
  /** A `ListSearch` for this list alone. */
  search?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const missing = usePagedList({
    queryKey: ['tv', 'wanted', 'missing'],
    load: async (query) => {
      const { episodes, total } = await api.tvMissing(query);
      return { rows: episodes, total };
    },
    pageSize: ROWS_PAGE_SIZE,
  });
  const getAll = useGetAllButton(
    'tv',
    { q: missing.q },
    t('get.all', { total: missing.total ?? 0 }),
  );
  return (
    <WantedList
      title={title(missing.total || undefined)}
      getAll={(missing.total ?? 0) > 1 ? getAll : undefined}
      search={search}
      list={missing}
      pagerLabel={t('wanted.missingPages')}
      error={t('tv.missingError')}
      loading={t('wanted.loading')}
      empty={t('wanted.nothingMissing')}
    >
      {(episode) => (
        <EpisodeRow
          key={episode.episodeId}
          episode={episode}
          detail={t('tv.missingEpisode', {
            series: episode.seriesTitle,
            season: episode.seasonNumber,
            episode: episode.episodeNumber,
            date: dateText(episode.airDate, i18n.language),
          })}
        />
      )}
    </WantedList>
  );
}
