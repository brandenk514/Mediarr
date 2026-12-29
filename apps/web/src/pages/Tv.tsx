import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type {
  TvMissingEpisodeDto,
  TvSeriesListItemDto,
  TvUpgradeCandidateDto,
} from '@mediarr/shared';
import { useGetAllButton } from '../components/GetButton';
import { LibraryHeader } from '../components/LibraryHeader';
import { ListSearch } from '../components/ListSearch';
import { PagedRows } from '../components/PagedRows';
import { PosterTile } from '../components/PosterTile';
import { TileGrid } from '../components/TileGrid';
import { WantedList, WantedRow } from '../components/WantedList';
import { NewTitles } from '../components/DiscoverRow';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateText } from '../lib/dates';
import { useViewParam } from '../lib/list-params';
import { qualityBadgeText } from '../lib/media-helpers';
import { usePageTitle } from '../lib/page-title';
import { GRID_PAGE_SIZE, ROWS_PAGE_SIZE, usePagedList } from '../lib/paged-list';
import { identifyAddress, seasonAddress, titleAddress } from '../lib/titles';
import { useFollowGets } from '../lib/wanted-gets';
import { TvCalendar } from './TvCalendar';

function tileCaption(t: TFunction, series: TvSeriesListItemDto): string {
  const { withFile, total: count, missing } = series.stats;
  const parts = [
    count === 0 ? t('tv.noEpisodes') : t('series.details.filesOf', { withFile, count }),
  ];
  if (missing > 0) parts.push(t('series.episodes.missingCount', { count: missing }));
  const quality = qualityBadgeText(series.bestQuality);
  if (quality !== null) parts.push(quality);
  if (series.tmdbId === null) parts.push(t('title.needsIdentify'));
  if (!series.monitored) parts.push(t('title.notMonitored'));
  return parts.join(' · ');
}

function Library() {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  const library = usePagedList({
    queryKey: ['tv', 'series'],
    load: async (query) => {
      const { series, total } = await api.tvSeries(query);
      return { rows: series, total };
    },
    pageSize: GRID_PAGE_SIZE,
  });
  return (
    <>
      <ListSearch label={t('tv.search')} />
      <PagedRows
        list={library}
        pagerLabel={t('tv.pages')}
        error={t('tv.error')}
        loading={t('tv.loading')}
        empty={t('tv.empty')}
      >
        {(rows) => (
          <TileGrid>
            {rows.map((series) => {
              const isUnmatched = series.tmdbId === null;
              return (
                <PosterTile
                  key={series.id}
                  kind="series"
                  shape="wide"
                  title={series.title}
                  artwork={series.backdropUrl}
                  poster={series.posterUrl}
                  to={
                    isUnmatched && isAdmin
                      ? identifyAddress('series', series.id)
                      : titleAddress('series', series.id)
                  }
                  caption={tileCaption(t, series)}
                  captionTone={isUnmatched ? 'notice' : 'plain'}
                  dimmed={series.stats.withFile === 0}
                />
              );
            })}
          </TileGrid>
        )}
      </PagedRows>
      {library.q === '' && <NewTitles type="series" />}
    </>
  );
}

/** One episode, with the artwork of its series. Opens the series at its season. */
function EpisodeRow({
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

/** Episodes without a file, and those whose file could be better, under one search. */
function Wanted() {
  const { t, i18n } = useTranslation();
  const missing = usePagedList({
    queryKey: ['tv', 'wanted', 'missing'],
    load: async (query) => {
      const { episodes, total } = await api.tvMissing(query);
      return { rows: episodes, total };
    },
    pageSize: ROWS_PAGE_SIZE,
  });
  const upgrades = usePagedList({
    queryKey: ['tv', 'wanted', 'upgrades'],
    load: async (query) => {
      const { upgradeCandidates, upgradeCandidatesTotal } = await api.tvWanted(query);
      return { rows: upgradeCandidates, total: upgradeCandidatesTotal };
    },
    pageSize: ROWS_PAGE_SIZE,
    pageParam: 'upgradePage',
  });
  useFollowGets('tv');
  const getAll = useGetAllButton(
    'tv',
    { q: missing.q },
    t('get.all', { total: missing.total ?? 0 }),
  );
  return (
    <>
      <ListSearch label={t('wanted.search')} />
      <div className="space-y-12">
        <WantedList
          title={
            missing.total ? t('wanted.missingCount', { total: missing.total }) : t('wanted.missing')
          }
          getAll={(missing.total ?? 0) > 1 ? getAll : undefined}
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
        <WantedList
          title={
            upgrades.total
              ? t('wanted.upgradesCount', { total: upgrades.total })
              : t('wanted.upgrades')
          }
          list={upgrades}
          pagerLabel={t('wanted.upgradesPages')}
          error={t('tv.upgradesError')}
          loading={t('wanted.loading')}
          empty={t('wanted.nothingToUpgrade')}
        >
          {(episode) => (
            <EpisodeRow
              key={episode.episodeId}
              episode={episode}
              upgrade
              detail={t('tv.upgradeEpisode', {
                series: episode.seriesTitle,
                season: episode.seasonNumber,
                episode: episode.episodeNumber,
                current: qualityBadgeText(episode.quality),
                preferred: qualityBadgeText(episode.preferredQuality),
              })}
            />
          )}
        </WantedList>
      </div>
    </>
  );
}

/** The series in the library, and what is still wanted for them (#593). */
export default function Tv() {
  const { t } = useTranslation();
  usePageTitle(t('tv.title'));
  const [view, setView] = useViewParam(['library', 'wanted', 'calendar']);
  return (
    <div className="space-y-6 pt-6">
      <LibraryHeader
        title={t('tv.title')}
        label={t('tv.view')}
        views={[
          { id: 'library', label: t('library.library') },
          { id: 'wanted', label: t('library.wanted') },
          { id: 'calendar', label: t('tv.calendar') },
        ]}
        value={view}
        onChange={setView}
      />
      {view === 'library' && <Library />}
      {view === 'wanted' && <Wanted />}
      {view === 'calendar' && <TvCalendar />}
    </div>
  );
}
