import { useTranslation } from 'react-i18next';
import { Button } from '../components/Button';
import { DiscoverTile } from '../components/DiscoverTile';
import { CompactSelect } from '../components/fields';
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
  useShownTypes,
  type BrowseChoice,
} from '../lib/discover';
import { useDiscoverPreferences } from '../lib/discover-settings';
import { usePageTitle } from '../lib/page-title';
import NotFound from './NotFound';

function Titles({ choice }: { choice: BrowseChoice }) {
  const { t } = useTranslation();
  const query = useBrowse(choice);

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
    return <EmptyState>{t('discover.empty')}</EmptyState>;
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

/** All popular or trending movies or series, or those of one genre (#342). */
export default function DiscoverBrowse() {
  const { t } = useTranslation();
  const shown = useShownTypes();
  const [choice, choose] = useBrowseChoice();
  const { type, genre, trending } = choice;
  const preferences = useDiscoverPreferences();
  const hides = choice.hideInLibrary ?? preferences.data?.defaults.hideInLibrary;
  const genres = useGenres().data;
  const isMovie = type === 'movie';
  const ofType = (isMovie ? genres?.movie : genres?.series) ?? [];
  const genreName = ofType.find(({ id }) => id === genre)?.name;

  function title(): string {
    if (genreName !== undefined) {
      return isMovie
        ? t('discover.browse.genreMovies', { genre: genreName })
        : t('discover.browse.genreSeries', { genre: genreName });
    }
    if (trending) {
      return isMovie ? t('discover.browse.trendingMovies') : t('discover.browse.trendingSeries');
    }
    // Not "popular" for a genre whose name is still loading.
    if (genre !== undefined) return isMovie ? t('discover.browse.movies') : t('discover.browse.series');
    return isMovie ? t('discover.popularMovies.title') : t('discover.popularSeries.title');
  }
  const heading = title();
  usePageTitle(heading);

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
        onChange={(next) => {
          // Movies and series share only some of the genres.
          const others = (next === 'movie' ? genres?.movie : genres?.series) ?? [];
          const isShared = others.some(({ id }) => id === genre);
          choose({ ...choice, type: next, genre: isShared ? genre : undefined });
        }}
      />
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        {ofType.length > 0 && (
          <CompactSelect
            label={t('discover.browse.genre')}
            showLabel="above"
            value={genreName === undefined ? '' : String(genre)}
            onChange={({ target }) =>
              choose({
                ...choice,
                genre: target.value === '' ? undefined : Number(target.value),
                trending: false,
              })
            }
          >
            <option value="">{t('discover.browse.anyGenre')}</option>
            {ofType.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </CompactSelect>
        )}
        <div className="sm:ml-auto">
          <Switch
            label={t('discover.browse.hideInLibrary')}
            checked={hides ?? false}
            // Until it is known what the server does by itself.
            disabled={hides === undefined && preferences.isPending}
            onChange={(hideInLibrary) => choose({ ...choice, hideInLibrary })}
          />
        </div>
      </div>
      {/* Another choice is another list, which starts at its first page. */}
      <Titles key={`${type} ${genre} ${trending} ${choice.hideInLibrary}`} choice={choice} />
      <TmdbNotice />
    </div>
  );
}
