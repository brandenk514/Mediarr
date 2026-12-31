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
import { ContinueRow } from '../components/ContinueRow';
import { InfoIcon } from '../components/icons';
import { ListRow, RowList } from '../components/ListRow';
import { LibraryTile } from '../components/LibraryTile';
import { PlayLink } from '../components/PlayLink';
import type { TileShape } from '../components/PosterTile';
import { RequestsOnTheWay } from '../components/RequestsOnTheWay';
import { DiscoverRow } from '../components/DiscoverRow';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { TileRow } from '../components/TileRow';
import { TitleLink } from '../components/TitleLink';
import { WatchlistButton } from '../components/WatchlistButton';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { DISCOVER_PATH, isNew, useTrending } from '../lib/discover';
import { ADD_MEDIA_FOLDER } from '../lib/library-scans';
import { usePageTitle } from '../lib/page-title';
import { timeLeftText } from '../lib/play-time';
import { kindText, titleAddress } from '../lib/titles';
import { watchedTitle } from '../lib/watch';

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

function facts(
  t: TFunction,
  { kind, year, seasons, resolution, play }: HomeFeaturedDto,
): string[] {
  const parts = [kindText(t, kind, year)];
  if (seasons) parts.push(t('home.featured.seasons', { count: seasons }));
  if (resolution !== null) parts.push(resolution);
  if (play?.episode) {
    const { seasonNumber: season, episodeNumber: episode } = play.episode;
    parts.push(t('play.episode', { season, episode }));
  }
  const timeLeft = timeLeftText(t, play ?? undefined);
  if (timeLeft !== null) parts.push(timeLeft);
  return parts;
}

/**
 * The title to go on with, or else the newest, across the top of the page and under the navigation. The
 * layers over the picture keep the text readable whatever the picture is: one
 * behind the navigation, one behind the text, and one that ends in the page.
 * Try changes with a white picture and the text at its longest.
 */
function Featured({ title }: { title: HomeFeaturedDto }) {
  const { t } = useTranslation();
  const { play } = title;
  const watched = play && watchedTitle(title.kind, title.id, play.episode);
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
      <div className="absolute inset-x-0 top-0 h-68 bg-linear-to-b from-canvas/85 via-canvas/75 via-75% to-transparent md:h-60 md:via-50% min-[84rem]:h-44" />
      <div className="absolute inset-0 bg-linear-to-t from-canvas via-canvas/75 to-canvas/10 md:bg-linear-to-r md:from-canvas/90 md:via-canvas/65 md:via-[max(50%,38rem)] md:to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-1/3 bg-linear-to-t from-canvas to-transparent" />
      <div className="relative min-w-0 space-y-4">
        <h1 className="line-clamp-3 max-w-140 pb-[0.12em] text-[clamp(2.25rem,5.4vw,4.75rem)] leading-[1.08] font-bold tracking-[-0.035em] text-balance">
          {title.title}
        </h1>
        {title.overview && (
          <p className="line-clamp-2 max-w-140 text-lg leading-normal text-ink">{title.overview}</p>
        )}
        <p className="max-w-140 text-base font-semibold">{facts(t, title).join(' · ')}</p>
        {/* May be wider than the text, so that three buttons stay on one line. */}
        <div className="flex flex-wrap gap-3">
          {watched && (
            <PlayLink
              title={watched}
              name={title.title}
              isStarted={play.positionMs !== null}
              look="main"
            />
          )}
          <TitleLink
            to={titleAddress(title.kind, title.id)}
            className={buttonClass('neutral', 'large')}
          >
            <InfoIcon />
            {t('home.featured.moreInfo')}
          </TitleLink>
          {title.tmdbId !== null && (
            <WatchlistButton
              // By its title: a second click must not be about the next one.
              key={title.id}
              title={{ type: title.kind, tmdbId: title.tmdbId, title: title.title }}
              size="large"
            />
          )}
        </div>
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
        <LibraryTile
          key={item.id}
          id={item.id}
          kind={item.kind}
          shape={shape}
          title={item.title}
          tmdbId={item.tmdbId}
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

/** An admin's first visit: without a media folder there is nothing to show, ever. */
function FirstRun() {
  const { t } = useTranslation();
  return (
    <div className="space-y-12 py-[clamp(2rem,7vw,6rem)]">
      <div className="space-y-6">
        <h1 className="max-w-[17ch] text-[clamp(2.5rem,5.4vw,4.75rem)] leading-[1.05] font-bold tracking-[-0.035em] text-balance">
          {t('home.firstRun.title')}
        </h1>
        <p className="max-w-[54ch] text-[19px] leading-normal text-ink-soft">
          {t('home.firstRun.text')}
        </p>
        <Link
          to="/settings/infrastructure"
          state={ADD_MEDIA_FOLDER}
          className={buttonClass('accent', 'large')}
        >
          {t('home.firstRun.add')}
        </Link>
      </div>
      <section className="max-w-190 space-y-3">
        <h2 className="text-[22px] font-bold tracking-tight">{t('home.firstRun.later')}</h2>
        <RowList>
          <ListRow
            title={t('home.firstRun.downloads.title')}
            detail={t('home.firstRun.downloads.text')}
            actions={
              <Link to="/settings/infrastructure" className={buttonClass()}>
                {t('home.firstRun.downloads.action')}
              </Link>
            }
          />
          <ListRow
            title={t('home.firstRun.people.title')}
            detail={t('home.firstRun.people.text')}
            actions={
              <Link to="/settings/users" className={buttonClass()}>
                {t('home.firstRun.people.action')}
              </Link>
            }
          />
        </RowList>
      </section>
    </div>
  );
}

/** There are media folders, but no titles yet: for an admin, where to see why. */
function EmptyLibrary() {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  if (!isAdmin) return <EmptyState>{t('home.empty.nothingYet')}</EmptyState>;
  return (
    <EmptyState
      action={
        <Link to="/settings/infrastructure" className={buttonClass()}>
          {t('home.empty.showFolders')}
        </Link>
      }
    >
      {t('home.empty.nothingFound')}
    </EmptyState>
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

  const { featured, rows, needsMediaFolder, continue: started } = home.data;
  if (rows.length === 0 && needsMediaFolder) {
    return (
      <>
        <FirstRun />
        <div className="-mx-gutter">
          <RequestsOnTheWay />
        </div>
      </>
    );
  }
  if (rows.length === 0) {
    return (
      <div className="space-y-4 py-[clamp(2rem,8vw,7rem)]">
        <h1 className="text-[clamp(2rem,4vw,3.25rem)] leading-tight font-bold tracking-[-0.03em]">
          {t('home.empty.title')}
        </h1>
        <EmptyLibrary />
        <div className="-mx-gutter pt-6">
          <RequestsOnTheWay />
        </div>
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
      {started.failed && (
        <div className="px-gutter">
          <ErrorState onRetry={() => void home.refetch()} isRetrying={home.isFetching}>
            {t('home.continue.error')}
          </ErrorState>
        </div>
      )}
      {started.items.length > 0 && <ContinueRow items={started.items} />}
      <RequestsOnTheWay />
      {rows.filter(isVideo).map(row)}
      <SomethingNew />
      {rows.filter((other) => !isVideo(other)).map(row)}
    </div>
  );
}
