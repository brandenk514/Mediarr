import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { WatchlistTitleDto } from '@mediarr/shared';
import { buttonClass } from '../components/Button';
import { PAGE_HEADING_CLASS } from '../components/DiscoverSubPage';
import { DiscoverTile } from '../components/DiscoverTile';
import { ListSearch } from '../components/ListSearch';
import { PagedRows } from '../components/PagedRows';
import { EmptyState } from '../components/states';
import { TileGrid } from '../components/TileGrid';
import { TmdbNotice } from '../components/TmdbNotice';
import { api } from '../lib/api';
import { captionText, comingOn, DISCOVER_PATH, useShownKinds, useShownTypes } from '../lib/discover';
import { usePageTitle } from '../lib/page-title';
import { GRID_PAGE_SIZE, usePagedList } from '../lib/paged-list';
import { requestAddress, requestKind } from '../lib/requests';
import { kindText } from '../lib/titles';
import { WATCHLIST_PATH } from '../lib/watchlist';

function Tile({ title: saved }: { title: WatchlistTitleDto }) {
  const { t, i18n } = useTranslation();
  const shown = useShownKinds();
  const asked = { ...saved, providerId: String(saved.tmdbId) };
  const { libraryStatus: status, year, ...rest } = saved;
  const type = requestKind(saved);
  const title = { ...rest, type, status, score: null };
  // The date is from when it was added. What the library has follows its own.
  const isComing = saved.libraryId === null && comingOn(title) !== null;
  return (
    <DiscoverTile
      title={title}
      caption={isComing ? captionText(t, i18n.language, title) : kindText(t, type, year)}
      to={requestAddress(asked, shown) ?? WATCHLIST_PATH}
    />
  );
}

/** What the user wants to remember, for nobody else to see (#533). */
export default function Watchlist() {
  const { t } = useTranslation();
  usePageTitle(t('watchlist.title'));
  const hasDiscover = useShownTypes()?.length !== 0;
  const list = usePagedList({
    queryKey: ['watchlist', 'list'],
    load: async (query) => {
      const { titles, total } = await api.watchlist(query);
      return { rows: titles, total };
    },
    pageSize: GRID_PAGE_SIZE,
  });
  const isEmpty = list.total === 0 && list.q === '' && !list.isStale;
  return (
    <div className="space-y-6 pt-6">
      <header className="space-y-2.5">
        <h1 className={PAGE_HEADING_CLASS}>{t('watchlist.title')}</h1>
        <p className="max-w-[80ch] text-[17px] text-ink-soft">{t('watchlist.note')}</p>
      </header>
      {isEmpty ? (
        <EmptyState
          action={
            hasDiscover && (
              <Link to={DISCOVER_PATH} className={buttonClass('accent')}>
                {t('watchlist.toDiscover')}
              </Link>
            )
          }
        >
          {t('watchlist.empty')}
        </EmptyState>
      ) : (
        <>
          <ListSearch label={t('watchlist.search')} />
          <PagedRows
            list={list}
            pagerLabel={t('watchlist.pages')}
            error={t('watchlist.error')}
            loading={t('watchlist.loading')}
            empty={t('watchlist.empty')}
          >
            {(titles) => (
              <TileGrid>
                {titles.map((title) => (
                  <Tile
                    key={`${title.module} ${title.tmdbId}`}
                    title={title}
                   
                  />
                ))}
              </TileGrid>
            )}
          </PagedRows>
          <TmdbNotice />
        </>
      )}
    </div>
  );
}
