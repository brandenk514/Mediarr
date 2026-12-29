import type { UseQueryResult } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { DiscoverPageDto, DiscoverTitleDto } from '@mediarr/shared';
import { browseAddress, isNew, isUnconfigured, usePopular, type VideoType } from '../lib/discover';
import { DiscoverTile } from './DiscoverTile';
import { ErrorState } from './states';
import { TileRow } from './TileRow';

/**
 * A row of titles from TMDB (#342). Takes no space while it loads, when it has
 * nothing to show, and on a server without a TMDB key. Runs to both edges of
 * the page, like `TileRow`.
 */
export function DiscoverRow({
  title,
  more,
  query,
  error,
  show = () => true,
}: {
  title: string;
  /** Where the rest is. `label` is for screen readers, when `text` alone says too little. */
  more?: { to: string; text: string; label?: string };
  query: Pick<UseQueryResult<DiscoverPageDto>, 'data' | 'error' | 'isFetching' | 'refetch'>;
  error: string;
  /** Which of the titles to show. */
  show?: (title: DiscoverTitleDto) => boolean;
}) {
  if (!query.data) {
    if (query.error === null || isUnconfigured(query.error)) return null;
    return (
      <div className="px-gutter">
        <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
          {error}
        </ErrorState>
      </div>
    );
  }
  const titles = query.data.titles.filter(show);
  if (titles.length === 0) return null;
  return (
    <TileRow
      title={title}
      shape="wide"
      more={
        more && (
          <Link
            to={more.to}
            aria-label={more.label}
            className="inline-flex min-h-11 items-center rounded-md text-[15px] font-semibold text-accent-ink hover:underline"
          >
            {more.text}
          </Link>
        )
      }
    >
      {titles.map((item) => (
        <DiscoverTile key={`${item.type} ${item.tmdbId}`} title={item} />
      ))}
    </TileRow>
  );
}

/** Below a library: popular titles that it doesn't have. */
export function NewTitles({ type }: { type: VideoType }) {
  const { t } = useTranslation();
  const popular = usePopular(type);
  return (
    <div className="-mx-gutter pt-4">
      <DiscoverRow
        title={t('discover.notInLibrary')}
        more={{ to: browseAddress({ type }), text: t('discover.more') }}
        query={popular}
        error={
          type === 'movie' ? t('discover.popularMovies.error') : t('discover.popularSeries.error')
        }
        show={isNew}
      />
    </div>
  );
}
