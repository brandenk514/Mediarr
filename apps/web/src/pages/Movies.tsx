import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { MovieLibraryItemDto, MovieUpgradeCandidateDto } from '@mediarr/shared';
import { useGetAllButton } from '../components/GetButton';
import { LibraryHeader } from '../components/LibraryHeader';
import { LibraryTile } from '../components/LibraryTile';
import { ListSearch } from '../components/ListSearch';
import { PagedRows } from '../components/PagedRows';
import { TileGrid } from '../components/TileGrid';
import { WantedList, WantedRow } from '../components/WantedList';
import { NewTitles } from '../components/DiscoverRow';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useViewParam } from '../lib/list-params';
import { qualityBadgeText } from '../lib/media-helpers';
import { usePageTitle } from '../lib/page-title';
import { GRID_PAGE_SIZE, ROWS_PAGE_SIZE, usePagedList } from '../lib/paged-list';
import { identifyAddress, titleAddress } from '../lib/titles';
import { useFollowGets } from '../lib/wanted-gets';

function tileCaption(t: TFunction, movie: MovieLibraryItemDto, hasFile: boolean): string {
  const parts = [movie.year?.toString() ?? null, qualityBadgeText(movie.quality)];
  if (!hasFile) parts.push(movie.released ? t('movie.noFile') : t('movies.notReleased'));
  if (movie.tmdbId === null) parts.push(t('title.needsIdentify'));
  if (!movie.monitored) parts.push(t('title.notMonitored'));
  return parts.filter((part) => part !== null).join(' · ');
}

function Library() {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  const library = usePagedList({
    queryKey: ['movies', 'library'],
    load: async (query) => {
      const { movies, total } = await api.movieLibrary(query);
      return { rows: movies, total };
    },
    pageSize: GRID_PAGE_SIZE,
  });
  return (
    <>
      <ListSearch label={t('movies.search')} />
      <PagedRows
        list={library}
        pagerLabel={t('movies.pages')}
        error={t('movies.error')}
        loading={t('movies.loading')}
        empty={t('movies.empty')}
      >
        {(movies) => (
          <TileGrid>
            {movies.map((movie) => {
              const hasFile = movie.filePath !== null;
              const isUnmatched = movie.tmdbId === null;
              return (
                <LibraryTile
                  key={movie.id}
                  id={movie.id}
                  kind="movie"
                  shape="wide"
                  title={movie.title}
                  tmdbId={movie.tmdbId}
                  artwork={movie.backdropUrl}
                  poster={movie.posterUrl}
                  to={
                    isUnmatched && isAdmin
                      ? identifyAddress('movie', movie.id)
                      : titleAddress('movie', movie.id)
                  }
                  caption={tileCaption(t, movie, hasFile)}
                  captionTone={isUnmatched ? 'notice' : 'plain'}
                  dimmed={!hasFile}
                />
              );
            })}
          </TileGrid>
        )}
      </PagedRows>
      {library.q === '' && <NewTitles type="movie" />}
    </>
  );
}

function upgradeText(t: TFunction, movie: MovieUpgradeCandidateDto): string {
  const current = qualityBadgeText(movie.quality);
  const preferred = qualityBadgeText(movie.preferredQuality);
  return movie.year === null
    ? t('movies.upgrade', { current, preferred })
    : t('movies.upgradeFrom', { year: movie.year, current, preferred });
}

/** Movies without a file, and those whose file could be better, under one search. */
function Wanted() {
  const { t } = useTranslation();
  const missing = usePagedList({
    queryKey: ['movies', 'wanted', 'missing'],
    load: async (query) => {
      const { movies, total } = await api.movieMissing(query);
      return { rows: movies, total };
    },
    pageSize: ROWS_PAGE_SIZE,
  });
  const upgrades = usePagedList({
    queryKey: ['movies', 'wanted', 'upgrades'],
    load: async (query) => {
      const { upgradeCandidates, upgradeCandidatesTotal } = await api.movieWanted(query);
      return { rows: upgradeCandidates, total: upgradeCandidatesTotal };
    },
    pageSize: ROWS_PAGE_SIZE,
    pageParam: 'upgradePage',
  });
  useFollowGets('movies');
  const getAll = useGetAllButton(
    'movies',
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
          error={t('movies.missingError')}
          loading={t('wanted.loading')}
          empty={t('wanted.nothingMissing')}
        >
          {(movie) => (
            <WantedRow
              key={movie.id}
              title={movie.title}
              detail={movie.year?.toString()}
              to={titleAddress('movie', movie.id)}
              artwork={movie.backdropUrl}
              poster={movie.posterUrl}
              artworkName={movie.title}
              get={{ module: 'movies', id: movie.id }}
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
          error={t('movies.upgradesError')}
          loading={t('wanted.loading')}
          empty={t('wanted.nothingToUpgrade')}
        >
          {(movie) => (
            <WantedRow
              key={movie.id}
              title={movie.title}
              detail={upgradeText(t, movie)}
              to={titleAddress('movie', movie.id)}
              artwork={movie.backdropUrl}
              poster={movie.posterUrl}
              artworkName={movie.title}
              get={{ module: 'movies', id: movie.id, upgrade: true }}
            />
          )}
        </WantedList>
      </div>
    </>
  );
}

/** The movies in the library, and what is still wanted for it (#593). */
export default function Movies() {
  const { t } = useTranslation();
  usePageTitle(t('movies.title'));
  const [view, setView] = useViewParam(['library', 'wanted']);
  return (
    <div className="space-y-6 pt-6">
      <LibraryHeader
        title={t('movies.title')}
        label={t('movies.view')}
        views={[
          { id: 'library', label: t('library.library') },
          { id: 'wanted', label: t('library.wanted') },
        ]}
        value={view}
        onChange={setView}
      />
      {view === 'library' ? <Library /> : <Wanted />}
    </div>
  );
}
