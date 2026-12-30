import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Navigate, useSearchParams } from 'react-router-dom';
import type { TvSeriesListItemDto } from '@mediarr/shared';
import { LibraryHeader } from '../components/LibraryHeader';
import { LibraryTile } from '../components/LibraryTile';
import { ListSearch } from '../components/ListSearch';
import { EpisodeRow, MissingEpisodes } from '../components/MissingEpisodes';
import { PagedRows } from '../components/PagedRows';
import { TileGrid } from '../components/TileGrid';
import { WantedList } from '../components/WantedList';
import { NewTitles } from '../components/DiscoverRow';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useViewParam } from '../lib/list-params';
import { qualityBadgeText } from '../lib/media-helpers';
import { usePageTitle } from '../lib/page-title';
import { useIsCovered } from '../lib/pop-up';
import { GRID_PAGE_SIZE, ROWS_PAGE_SIZE, usePagedList } from '../lib/paged-list';
import { identifyAddress, titleAddress } from '../lib/titles';
import { useFollowGets } from '../lib/wanted-gets';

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
                <LibraryTile
                  key={series.id}
                  id={series.id}
                  kind="series"
                  shape="wide"
                  title={series.title}
                  tmdbId={series.tmdbId}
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

/** Episodes without a file, and those whose file could be better, under one search. */
function Wanted() {
  const { t } = useTranslation();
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
  return (
    <>
      <ListSearch label={t('wanted.search')} />
      <div className="space-y-12">
        <MissingEpisodes
          title={(total) =>
            total === undefined ? t('wanted.missing') : t('wanted.missingCount', { total })
          }
        />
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
  const [view, setView] = useViewParam(['library', 'wanted']);
  const [params] = useSearchParams();
  const isCovered = useIsCovered();
  // The calendar was a view of this page until it got its own (#597).
  if (params.get('view') === 'calendar' && !isCovered) return <Navigate to="/calendar" replace />;
  return (
    <div className="space-y-6 pt-6">
      <LibraryHeader
        title={t('tv.title')}
        label={t('tv.view')}
        views={[
          { id: 'library', label: t('library.library') },
          { id: 'wanted', label: t('library.wanted') },
        ]}
        value={view}
        onChange={setView}
      />
      {view === 'library' && <Library />}
      {view === 'wanted' && <Wanted />}
    </div>
  );
}
