import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { DiscoverTitleDto } from '@mediarr/shared';
import { buttonClass } from '../components/Button';
import { DiscoverRow } from '../components/DiscoverRow';
import { InfoIcon } from '../components/icons';
import { LibraryHeader } from '../components/LibraryHeader';
import { RequestButton } from '../components/RequestButton';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { TitleLink } from '../components/TitleLink';
import { TmdbNotice } from '../components/TmdbNotice';
import { WatchlistButton } from '../components/WatchlistButton';
import { useAuth } from '../lib/auth';
import {
  browseAddress,
  captionText,
  discoverAddress,
  isNew,
  isUnconfigured,
  useGenres,
  usePopular,
  useShownTypes,
  useTrending,
  useUpcoming,
  type VideoType,
} from '../lib/discover';
import { useViewParam } from '../lib/list-params';
import { usePageTitle } from '../lib/page-title';
import { useTitleRequest } from '../lib/requests';
import NotFound from './NotFound';

/** One trending title, large. The layers over the picture keep the text readable. */
function Featured({ title }: { title: DiscoverTitleDto }) {
  const { t, i18n } = useTranslation();
  const { requestedText } = useTitleRequest(title);
  return (
    <section className="relative mx-gutter flex min-h-[clamp(20rem,30vw,30rem)] items-end overflow-hidden rounded-lg px-5 pt-24 pb-6 md:px-10 md:pb-10">
      <img
        // A new title starts without the last one's picture.
        key={title.backdropUrlLarge}
        src={title.backdropUrlLarge ?? undefined}
        alt=""
        fetchPriority="high"
        className="absolute inset-0 size-full object-cover object-[50%_20%]"
      />
      {/* The middle of it is where the text ends, so that a white picture leaves 4.5:1. */}
      <div className="absolute inset-0 bg-linear-to-t from-canvas/95 via-canvas/65 via-[calc(100%-6rem)] to-canvas/10 md:bg-linear-to-r md:from-canvas/90 md:via-canvas/65 md:via-[max(50%,38rem)] md:to-transparent" />
      <div className="relative min-w-0 space-y-3.5">
        <h2 className="line-clamp-3 max-w-140 pb-[0.12em] text-[clamp(2rem,4.4vw,4rem)] leading-[1.08] font-bold tracking-[-0.035em] text-balance">
          {title.title}
        </h2>
        {title.overview && (
          <p className="line-clamp-2 max-w-140 text-lg leading-normal text-ink">{title.overview}</p>
        )}
        <p className="max-w-140 font-semibold">
          {t('discover.trending.featured', { facts: captionText(t, i18n.language, title) })}
        </p>
        {/* May be wider than the text, but not than the picture, which cuts off the rest. */}
        <div className="flex flex-wrap items-center gap-3">
          {/* By its title: the next one must not be requested by a second click. */}
          <RequestButton key={`${title.type} ${title.tmdbId}`} title={title} look="main" />
          {requestedText !== null && (
            <p className="min-w-0 font-semibold wrap-anywhere">{requestedText}</p>
          )}
          <WatchlistButton
            key={`watchlist ${title.type} ${title.tmdbId}`}
            title={title}
            size="large"
            text={t('watchlist.add')}
          />
          <TitleLink to={discoverAddress(title)} className={buttonClass('neutral', 'large')}>
            <InfoIcon />
            {t('home.featured.moreInfo')}
          </TitleLink>
        </div>
      </div>
    </section>
  );
}

/** From the approved design. White text has at least 4.5:1 on each. */
const GENRE_COLORS = [
  'bg-[#7a5a2b]',
  'bg-[#8a4a2f]',
  'bg-[#3d4759]',
  'bg-[#6b3a50]',
  'bg-[#2f5f55]',
  'bg-[#5c2230]',
  'bg-[#414c78]',
  'bg-[#7a3f68]',
  'bg-[#2c5a7a]',
  'bg-[#4e5633]',
];

/** Tiles to one genre of movies or series. */
function Genres({ type }: { type: VideoType }) {
  const { t } = useTranslation();
  const query = useGenres();
  if (!query.data) {
    if (query.error === null) return null;
    return (
      <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
        {t('discover.genres.error')}
      </ErrorState>
    );
  }
  const genres = type === 'movie' ? query.data.movie : query.data.series;
  if (genres.length === 0) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-[clamp(1.125rem,5vw,1.375rem)] leading-tight font-bold tracking-[-0.015em]">
        {t('discover.genres.title')}
      </h2>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(9.5rem,100%),1fr))] gap-2.5">
        {genres.map(({ id, name }, index) => (
          <li key={id}>
            <Link
              to={browseAddress({ type, filters: { genre: id } })}
              className={`flex h-full min-h-21 items-end rounded-md p-4 font-bold text-white wrap-anywhere hover:brightness-125 motion-safe:transition ${GENRE_COLORS[index % GENRE_COLORS.length]}`}
            >
              {name}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Everything for one choice of type; both when it is undefined. */
function Titles({ type }: { type?: VideoType }) {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  // A genre and "See all" lead to one type; the page there switches to the other.
  const browseType = type ?? 'movie';
  const trending = useTrending(type);
  const upcoming = useUpcoming(type);
  const movies = usePopular('movie', type !== 'series');
  const series = usePopular('series', type !== 'movie');

  if (isUnconfigured(trending.error)) {
    return (
      <EmptyState>{isAdmin ? t('discover.noKeyAdmin') : t('discover.noKey')}</EmptyState>
    );
  }
  const rows = [trending, upcoming, ...(type === 'series' ? [] : [movies]), ...(type === 'movie' ? [] : [series])];
  const hasTitles = rows.some(({ data }) => data !== undefined);
  if (trending.isPending || (!hasTitles && rows.some(({ isPending }) => isPending))) {
    return <LoadingState>{t('discover.loading')}</LoadingState>;
  }
  // TMDB is down: say so once, not in every row.
  if (!hasTitles) {
    return (
      <ErrorState
        onRetry={() => rows.forEach((row) => void row.refetch())}
        isRetrying={rows.some(({ isFetching }) => isFetching)}
      >
        {t('discover.browse.error')}
      </ErrorState>
    );
  }

  const withPicture = (trending.data?.titles ?? []).filter(
    ({ backdropUrlLarge }) => backdropUrlLarge !== null,
  );
  const featured = withPicture.find(isNew) ?? withPicture[0];
  const seeAll = (row: string, to: string) => ({
    to,
    text: t('discover.seeAll'),
    label: t('discover.seeAllOf', { row }),
  });
  if (rows.every(({ data }) => data?.titles.length === 0)) return <EmptyState>{t('discover.empty')}</EmptyState>;

  return (
    <>
      {/* The rows run to both edges of the page. */}
      <div className="-mx-gutter space-y-9">
        {featured && <Featured title={featured} />}
        <DiscoverRow
          title={t('discover.trending.title')}
          more={seeAll(t('discover.trending.title'), browseAddress({ type: browseType, trending: true }))}
          query={trending}
          error={t('discover.trending.error')}
          show={(title) => title !== featured}
        />
        <DiscoverRow
          title={t('discover.upcoming.title')}
          query={upcoming}
          error={t('discover.upcoming.error')}
        />
        {type !== 'series' && (
          <DiscoverRow
            title={t('discover.popularMovies.title')}
            more={seeAll(t('discover.popularMovies.title'), browseAddress({ type: 'movie' }))}
            query={movies}
            error={t('discover.popularMovies.error')}
          />
        )}
        {type !== 'movie' && (
          <DiscoverRow
            title={t('discover.popularSeries.title')}
            more={seeAll(t('discover.popularSeries.title'), browseAddress({ type: 'series' }))}
            query={series}
            error={t('discover.popularSeries.error')}
          />
        )}
      </div>
      <Genres type={browseType} />
      <TmdbNotice />
    </>
  );
}

/** Trending, coming and popular titles from TMDB, and genres to browse (#342). */
export default function Discover() {
  const { t } = useTranslation();
  usePageTitle(t('discover.title'));
  const shown = useShownTypes();
  const [view, setView] = useViewParam(['everything', 'movie', 'series']);
  if (shown?.length === 0) return <NotFound />;

  const hasBoth = shown?.length !== 1;
  const type = hasBoth ? (view === 'everything' ? undefined : view) : shown[0];
  return (
    <div className="space-y-9 pt-6">
      {hasBoth ? (
        <LibraryHeader
          title={t('discover.title')}
          label={t('discover.view')}
          look="separate"
          views={[
            { id: 'everything', label: t('discover.everything') },
            { id: 'movie', label: t('discover.movies') },
            { id: 'series', label: t('discover.series') },
          ]}
          value={view}
          onChange={setView}
        />
      ) : (
        <h1 className="text-[clamp(2rem,4vw,3.25rem)] leading-tight font-bold tracking-[-0.03em]">
          {t('discover.title')}
        </h1>
      )}
      <Titles type={type} />
    </div>
  );
}
