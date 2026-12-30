import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { unfitFilters } from '@mediarr/shared';
import { Button } from '../components/Button';
import { ActiveFilters, MainFilters, MoreFilters } from '../components/DiscoverFilters';
import { DiscoverTile } from '../components/DiscoverTile';
import { LibraryHeader } from '../components/LibraryHeader';
import { BackToList } from '../components/ListLink';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { Switch } from '../components/Switch';
import { TileGrid } from '../components/TileGrid';
import { TmdbNotice } from '../components/TmdbNotice';
import {
  DISCOVER_PATH,
  isUnconfigured,
  useBrowse,
  useBrowseChoice,
  useGenres,
  useRatings,
  useServices,
  useShownTypes,
} from '../lib/discover';
import {
  activeFilters,
  changed,
  fitting,
  useNames,
  withoutSort,
  type FilterChange,
} from '../lib/discover-filters';
import { originalLanguageName, useDiscoverPreferences } from '../lib/discover-settings';
import { usePageTitle } from '../lib/page-title';
import NotFound from './NotFound';

function Titles({
  query,
  isFiltered,
}: {
  query: ReturnType<typeof useBrowse>;
  isFiltered: boolean;
}) {
  const { t } = useTranslation();

  if (!query.data) {
    if (isUnconfigured(query.error)) return <EmptyState>{t('discover.noKey')}</EmptyState>;
    return query.isError ? (
      <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
        {t('discover.browse.error')}
      </ErrorState>
    ) : (
      <LoadingState>{t('discover.loading')}</LoadingState>
    );
  }

  // The list moves between two requests, so a title can come twice.
  const titles = new Map(
    query.data.pages.flatMap((page) => page.titles).map((title) => [title.tmdbId, title]),
  );
  if (titles.size === 0 && !query.hasNextPage) {
    return (
      <EmptyState>
        {isFiltered ? t('discover.browse.noMatch') : t('discover.empty')}
      </EmptyState>
    );
  }
  const isLoadingMore = query.isFetchingNextPage;
  return (
    <div className="space-y-8">
      {titles.size === 0 && <EmptyState>{t('discover.browse.allHidden')}</EmptyState>}
      <TileGrid>
        {[...titles.values()].map((title) => (
          <DiscoverTile key={title.tmdbId} title={title} />
        ))}
      </TileGrid>
      {query.isFetchNextPageError ? (
        <ErrorState onRetry={() => void query.fetchNextPage()}>
          {t('discover.browse.moreError')}
        </ErrorState>
      ) : (
        query.hasNextPage && (
          // aria-disabled, not disabled: the keyboard focus must stay on it.
          <Button
            aria-disabled={isLoadingMore}
            onClick={isLoadingMore ? undefined : () => void query.fetchNextPage()}
          >
            {isLoadingMore ? t('discover.browse.loadingMore') : t('discover.browse.showMore')}
          </Button>
        )
      )}
    </div>
  );
}

/** All popular or trending movies or series, or those that match the filters (#342, #523). */
export default function DiscoverBrowse() {
  const { t, i18n } = useTranslation();
  const shown = useShownTypes();
  const [address, choose] = useBrowseChoice();
  const { type, trending } = address;
  const isMovie = type === 'movie';
  const moreId = useId();
  const moreButton = useRef<HTMLButtonElement>(null);
  const [isMoreOpen, setIsMoreOpen] = useState(false);

  const preferences = useDiscoverPreferences();
  const defaults = preferences.data?.defaults;
  const hides = address.hideInLibrary ?? defaults?.hideInLibrary;
  const genres = useGenres().data;
  const ofType = (isMovie ? genres?.movie : genres?.series) ?? [];
  const services = useServices(type).data;

  // The server refuses a rating that the region doesn't have, as after a change
  // of the region or in an address from somebody else.
  const { rating } = address.filters;
  const ratings = useRatings(isMovie && (isMoreOpen || rating !== undefined));
  const isForeign =
    rating !== undefined && ratings.data !== undefined && !ratings.data.ratings.includes(rating);
  const filters = isForeign ? changed(address.filters, { rating: undefined }) : address.filters;
  const query = useBrowse(
    { ...address, filters },
    shown?.includes(type) === true && (rating === undefined || !ratings.isPending),
  );

  const nameOf = useNames(filters);
  const genreName = ofType.find(({ id }) => id === filters.genre)?.name;
  const active = activeFilters(
    t,
    i18n.language,
    type,
    filters,
    {
      genre: genreName,
      service: services?.services.find(({ id }) => id === filters.service)?.name,
      language: (code) => originalLanguageName(code, i18n.language),
      named: nameOf,
    },
    new Date().getFullYear(),
  );

  /** False when it doesn't fit the others, as the wrong end of a range; nothing changes then. */
  function change(next: FilterChange): boolean {
    let fits = true;
    choose((latest) => {
      const known = isForeign ? changed(latest.filters, { rating: undefined }) : latest.filters;
      const wanted = changed(known, next);
      fits = unfitFilters(latest.type, wanted).length === 0;
      return fits ? { ...latest, filters: wanted, trending: false } : latest;
    });
    return fits;
  }

  function title(): string {
    if (trending) {
      return isMovie ? t('discover.browse.trendingMovies') : t('discover.browse.trendingSeries');
    }
    if (Object.keys(filters).length === 0) {
      return isMovie ? t('discover.popularMovies.title') : t('discover.popularSeries.title');
    }
    // A single filter gives the page its name, once that has loaded.
    const { studio, network, keywords } = filters;
    if (active.length === 1) {
      if (genreName !== undefined) {
        return isMovie
          ? t('discover.browse.genreMovies', { genre: genreName })
          : t('discover.browse.genreSeries', { genre: genreName });
      }
      const studioName = studio === undefined ? undefined : nameOf('studio', studio);
      if (studioName !== undefined) {
        return isMovie
          ? t('discover.browse.studioMovies', { name: studioName })
          : t('discover.browse.studioSeries', { name: studioName });
      }
      const networkName = network === undefined ? undefined : nameOf('network', network);
      if (networkName !== undefined) return t('discover.browse.networkSeries', { name: networkName });
      const keywordName = keywords === undefined ? undefined : nameOf('keyword', keywords[0]!);
      if (keywordName !== undefined) {
        return isMovie
          ? t('discover.browse.keywordMovies', { name: keywordName })
          : t('discover.browse.keywordSeries', { name: keywordName });
      }
    }
    return isMovie ? t('discover.browse.movies') : t('discover.browse.series');
  }
  const heading = title();
  usePageTitle(heading);

  function countText(): string | null {
    // Those that trend are some of all, and TMDB doesn't say how many.
    const count = trending ? null : (query.data?.pages[0]?.totalTitles ?? null);
    if (count === null) return null;
    // TMDB doesn't know what is hidden here.
    if (hides || defaults?.hideRequested) {
      return isMovie
        ? t('discover.browse.movieCountHidden', { count })
        : t('discover.browse.seriesCountHidden', { count });
    }
    return isMovie
      ? t('discover.browse.movieCount', { count })
      : t('discover.browse.seriesCount', { count });
  }

  if (shown === undefined) return <LoadingState>{t('discover.loading')}</LoadingState>;
  if (!shown.includes(type)) return <NotFound />;

  return (
    <div className="space-y-6 pt-2">
      <BackToList to={DISCOVER_PATH} label={t('discover.browse.back')}>
        {t('discover.title')}
      </BackToList>
      <LibraryHeader
        title={heading}
        label={t('discover.browse.type')}
        views={shown.map((id) => ({
          id,
          label: id === 'movie' ? t('discover.browse.movies') : t('discover.browse.series'),
        }))}
        value={type}
        onChange={(next) =>
          choose((latest) => {
            // The button of the type that is on can be pressed as well.
            if (next === latest.type) return latest;
            // Movies and series share only some of the genres, and the length of
            // an episode is another thing than that of a movie.
            const others = (next === 'movie' ? genres?.movie : genres?.series) ?? [];
            const isShared = others.some(({ id }) => id === latest.filters.genre);
            const kept = changed(latest.filters, {
              ...(!isShared && { genre: undefined }),
              minRuntime: undefined,
              maxRuntime: undefined,
            });
            return { ...latest, type: next, filters: fitting(next, kept) };
          })
        }
      />
      <MainFilters
        type={type}
        filters={filters}
        genres={ofType}
        services={services}
        onChange={change}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <p role="status" className="text-[17px] font-semibold empty:hidden">
            {countText()}
          </p>
          <ActiveFilters
            active={active}
            onRemove={change}
            onClear={() =>
              choose((latest) => ({
                ...latest,
                filters: changed({}, { sort: latest.filters.sort }),
              }))
            }
            nextFocus={moreButton}
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 sm:ml-auto">
          <Button
            ref={moreButton}
            aria-expanded={isMoreOpen}
            aria-controls={isMoreOpen ? moreId : undefined}
            onClick={() => setIsMoreOpen(!isMoreOpen)}
          >
            {t('discover.filters.more')}
          </Button>
          <Switch
            label={t('discover.browse.hideInLibrary')}
            checked={hides ?? false}
            // Until it is known what the server does by itself.
            disabled={hides === undefined && preferences.isPending}
            onChange={(hideInLibrary) => choose((latest) => ({ ...latest, hideInLibrary }))}
          />
        </div>
      </div>
      {isMoreOpen && (
        <MoreFilters
          id={moreId}
          type={type}
          filters={filters}
          ratings={ratings.data}
          onChange={change}
        />
      )}
      <Titles query={query} isFiltered={Object.keys(withoutSort(filters)).length > 0} />
      <TmdbNotice streaming />
    </div>
  );
}
