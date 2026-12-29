import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type {
  HomeFeaturedDto,
  HomeResponseDto,
  HomeRowId,
  HomeTitleDto,
} from '@mediarr/shared';
import { buttonClass } from '../components/Button';
import { InfoIcon } from '../components/icons';
import { PosterTile, type TileShape } from '../components/PosterTile';
import { DiscoverRow } from '../components/DiscoverRow';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { TileRow } from '../components/TileRow';
import { TitleLink } from '../components/TitleLink';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { DISCOVER_PATH, isNew, useTrending } from '../lib/discover';
import { usePageTitle } from '../lib/page-title';
import { kindText, titleAddress } from '../lib/titles';

const ROW_SHAPE: Record<HomeRowId, TileShape> = {
  'recent-series': 'wide',
  'recent-movies': 'wide',
  'recent-albums': 'square',
  'recent-books': 'book',
};

function rowText(t: TFunction, id: HomeRowId): { title: string; error: string } {
  switch (id) {
    case 'recent-series':
      return { title: t('home.recentSeries.title'), error: t('home.recentSeries.error') };
    case 'recent-movies':
      return { title: t('home.recentMovies.title'), error: t('home.recentMovies.error') };
    case 'recent-albums':
      return { title: t('home.recentAlbums.title'), error: t('home.recentAlbums.error') };
    case 'recent-books':
      return { title: t('home.recentBooks.title'), error: t('home.recentBooks.error') };
  }
}

function facts(t: TFunction, { kind, year, seasons, resolution }: HomeFeaturedDto): string[] {
  const parts = [kindText(t, kind, year)];
  if (seasons) parts.push(t('home.featured.seasons', { count: seasons }));
  if (resolution !== null) parts.push(resolution);
  return parts;
}

/**
 * The newest title, across the top of the page and under the navigation. The
 * layers over the picture keep the text readable whatever the picture is: one
 * behind the navigation, one behind the text, and one that ends in the page.
 */
function Featured({ title }: { title: HomeFeaturedDto }) {
  const { t } = useTranslation();
  return (
    <section
      data-under-nav
      className="relative flex min-h-[clamp(30rem,46vw,46rem)] items-end px-gutter pt-72 pb-8 md:pt-56 md:pb-12 min-[84rem]:pt-36"
    >
      <img
        // A new title starts without the last one's picture.
        key={title.artworkUrl}
        src={title.artworkUrl}
        alt=""
        fetchPriority="high"
        className="absolute inset-0 size-full object-cover object-[50%_20%]"
      />
      <div className="absolute inset-x-0 top-0 h-60 bg-linear-to-b from-canvas/85 via-canvas/70 to-transparent min-[84rem]:h-44" />
      <div className="absolute inset-0 bg-linear-to-t from-canvas via-canvas/75 to-canvas/10 md:bg-linear-to-r md:from-canvas/90 md:via-canvas/65 md:to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-1/3 bg-linear-to-t from-canvas to-transparent" />
      <div className="relative max-w-140 min-w-0 space-y-4">
        <h1 className="line-clamp-3 text-[clamp(2.25rem,5.4vw,4.75rem)] leading-[1.08] font-bold tracking-[-0.035em] text-balance">
          {title.title}
        </h1>
        {title.overview && (
          <p className="line-clamp-2 text-lg leading-normal text-ink">{title.overview}</p>
        )}
        <p className="text-base font-semibold">{facts(t, title).join(' · ')}</p>
        <TitleLink
          to={titleAddress(title.kind, title.id)}
          className={buttonClass('neutral', 'large')}
        >
          <InfoIcon />
          {t('home.featured.moreInfo')}
        </TitleLink>
      </div>
    </section>
  );
}

function tileCaption({ creator, year }: HomeTitleDto): string | undefined {
  return creator ?? year?.toString();
}

function Row({
  row,
  onRetry,
  isRetrying,
}: {
  row: HomeResponseDto['rows'][number];
  onRetry: () => void;
  isRetrying: boolean;
}) {
  const { t } = useTranslation();
  const { title, error } = rowText(t, row.id);
  if (row.failed) {
    return (
      <div className="px-gutter">
        <ErrorState onRetry={onRetry} isRetrying={isRetrying}>
          {error}
        </ErrorState>
      </div>
    );
  }
  const shape = ROW_SHAPE[row.id];
  return (
    <TileRow title={title} shape={shape}>
      {row.items.map((item) => (
        <PosterTile
          key={item.id}
          kind={item.kind}
          shape={shape}
          title={item.title}
          artwork={item.artworkUrl}
          poster={item.posterUrl}
          to={titleAddress(item.kind, item.id)}
          caption={tileCaption(item)}
        />
      ))}
    </TileRow>
  );
}

/** Trending titles that are not in the library, with the way to the rest of Discover. */
function SomethingNew() {
  const { t } = useTranslation();
  const trending = useTrending();
  return (
    <DiscoverRow
      title={t('home.somethingNew.title')}
      more={{ to: DISCOVER_PATH, text: t('discover.more') }}
      query={trending}
      error={t('home.somethingNew.error')}
      show={isNew}
    />
  );
}

/** Before there is anything to show: what an admin can do about it, if anything. */
function EmptyLibrary({ needsMediaServer }: { needsMediaServer: boolean }) {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  if (needsMediaServer) {
    return (
      <EmptyState
        action={
          <Link to="/settings/infrastructure" className={buttonClass('accent')}>
            {t('home.empty.addMediaServer')}
          </Link>
        }
      >
        {t('home.empty.noMediaServer')}
      </EmptyState>
    );
  }
  return (
    <EmptyState>{isAdmin ? t('home.empty.nothingSynced') : t('home.empty.nothingYet')}</EmptyState>
  );
}

export default function Home() {
  const { t } = useTranslation();
  usePageTitle(t('home.title'));
  const home = useQuery({ queryKey: ['home'], queryFn: api.home });

  if (!home.data) {
    return (
      <>
        <h1 className="sr-only">{t('home.title')}</h1>
        {home.isError ? (
          <ErrorState onRetry={() => void home.refetch()} isRetrying={home.isFetching}>
            {t('home.error')}
          </ErrorState>
        ) : (
          <LoadingState>{t('home.loading')}</LoadingState>
        )}
      </>
    );
  }

  const { featured, rows, needsMediaServer } = home.data;
  if (rows.length === 0) {
    return (
      <div className="space-y-4 py-[clamp(2rem,8vw,7rem)]">
        <h1 className="text-[clamp(2rem,4vw,3.25rem)] leading-tight font-bold tracking-[-0.03em]">
          {t('home.empty.title')}
        </h1>
        <EmptyLibrary needsMediaServer={needsMediaServer} />
      </div>
    );
  }
  const row = (row: HomeResponseDto['rows'][number]) => (
    <Row
      key={row.id}
      row={row}
      onRetry={() => void home.refetch()}
      isRetrying={home.isFetching}
    />
  );
  // What is new goes after the series and movies, which it is about.
  const isVideo = ({ id }: { id: HomeRowId }) => id === 'recent-series' || id === 'recent-movies';
  return (
    // The rows and the picture run to both edges of the page.
    <div className="-mx-gutter space-y-9">
      {featured ? <Featured title={featured} /> : <h1 className="sr-only">{t('home.title')}</h1>}
      {rows.filter(isVideo).map(row)}
      <SomethingNew />
      {rows.filter((other) => !isVideo(other)).map(row)}
    </div>
  );
}
