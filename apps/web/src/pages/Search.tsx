import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { parseTitleIdSearch, type SearchResponseDto } from '@mediarr/shared';
import { DiscoverRow } from '../components/DiscoverRow';
import { LibraryTile } from '../components/LibraryTile';
import { PosterTile } from '../components/PosterTile';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { TILE_WIDTH, TileRow } from '../components/TileRow';
import { WorkRows } from '../components/WorkRows';
import { api } from '../lib/api';
import {
  isNew,
  isUnconfigured,
  personAddress,
  useDiscoverSearch,
  useShownKinds,
} from '../lib/discover';
import { useLibraryQuery } from '../lib/library-search';
import { usePageTitle } from '../lib/page-title';
import { KIND_SHAPE, kindText, titleAddress } from '../lib/titles';

function Results({ results }: { results: SearchResponseDto['results'] }) {
  const { t } = useTranslation();
  return (
    // The row runs to both edges of the page.
    <div className="-mx-gutter">
      <TileRow title={t('search.inLibrary')}>
        {results.map(({ kind, id, tmdbId, title, year, creator, artworkUrl, posterUrl }) => (
          <div key={id} className={TILE_WIDTH[KIND_SHAPE[kind]]}>
            <LibraryTile
              id={id}
              withPlay
              kind={kind}
              shape={KIND_SHAPE[kind]}
              title={title}
              tmdbId={tmdbId}
              artwork={artworkUrl}
              poster={posterUrl}
              to={titleAddress(kind, id)}
              caption={creator ?? kindText(t, kind, year)}
              captionHasKind={creator === null}
            />
          </div>
        ))}
      </TileRow>
    </div>
  );
}

/**
 * What the providers know by that name (#616): titles that the library doesn't
 * have, and people. Each row shows as soon as its own provider has answered.
 */
function Elsewhere({ query }: { query: string }) {
  const { t } = useTranslation();
  const shown = useShownKinds();
  const found = useDiscoverSearch(query);
  const people = found.data?.people ?? [];
  return (
    <div className="-mx-gutter space-y-6">
      <DiscoverRow
        title={t('discover.notInLibrary')}
        query={found}
        error={t('discover.searchError')}
        show={isNew}
      />
      {people.length > 0 && (
        <TileRow title={t('search.people')} shape="round">
          {people.map(({ tmdbId, name, photoUrl, knownFor }) => (
            <PosterTile
              key={tmdbId}
              kind="person"
              shape="round"
              title={name}
              artwork={photoUrl}
              to={personAddress(tmdbId)}
              caption={knownFor ?? t('kinds.person')}
            />
          ))}
        </TileRow>
      )}
      {shown?.includes('album') && <WorkRows type="album" query={query} />}
      {shown?.includes('book') && <WorkRows type="book" query={query} />}
    </div>
  );
}

/** The titles with the TMDB, IMDb or TVDB id that was searched for (#524), in the library or not. */
function FoundById({ query }: { query: string }) {
  const { t } = useTranslation();
  const found = useDiscoverSearch(query);
  if (isUnconfigured(found.error)) return <EmptyState>{t('discover.noKey')}</EmptyState>;
  if (found.isPending) return <LoadingState>{t('search.loadingId')}</LoadingState>;
  if (found.data?.titles.length === 0) return <EmptyState>{t('search.unknownId')}</EmptyState>;
  return (
    <div className="-mx-gutter">
      <DiscoverRow title={t('search.byId')} query={found} error={t('search.idError')} />
    </div>
  );
}

/** The results for the text in the top bar's search (#588), which is in the address. */
export default function Search() {
  const { t } = useTranslation();
  const query = useLibraryQuery();
  usePageTitle(query === '' ? t('search.title') : t('search.titleFor', { query }));
  // Only TMDB knows these ids. Without Discover it is a search like any other.
  const shown = useShownKinds();
  const hasTmdb = !shown || shown.includes('movie') || shown.includes('series');
  const isIdSearch = hasTmdb && parseTitleIdSearch(query) !== null;
  // No older results while these load: they would stand under the new text.
  const search = useQuery({
    queryKey: ['search', query],
    queryFn: ({ signal }) => api.search(query, signal),
    enabled: query !== '' && !isIdSearch,
  });

  const count = search.data?.results.length ?? 0;
  const truncated = search.data?.truncated ?? false;
  function status(): string {
    if (query === '') return t('search.start');
    if (!search.data) return '';
    if (count === 0) return t('search.nothing', { query });
    return truncated
      ? t('search.foundMore', { count, query })
      : t('search.found', { count, query });
  }
  const statusText = status();

  return (
    <div className="space-y-6 pt-6">
      <h1 className="text-[clamp(2rem,4vw,3.25rem)] leading-tight font-bold tracking-[-0.03em] wrap-anywhere">
        {query === '' ? t('search.title') : t('search.resultsFor', { query })}
      </h1>
      {/* Always there, because screen readers only announce changes to a status
          they know. Hiding it while empty would take it away from them. When
          the tiles say it all, only they need the words. */}
      <p
        role="status"
        className={
          statusText === '' || (count > 0 && !truncated)
            ? 'sr-only'
            : 'max-w-[64ch] text-[17px] text-ink-soft wrap-anywhere'
        }
      >
        {statusText}
      </p>
      {search.isLoading && <LoadingState>{t('search.loading')}</LoadingState>}
      {search.isError && !search.data && (
        <ErrorState onRetry={() => void search.refetch()} isRetrying={search.isFetching}>
          {t('search.error')}
        </ErrorState>
      )}
      {/* A new search starts at the beginning of the row. */}
      {search.data && count > 0 && <Results key={query} results={search.data.results} />}
      {query !== '' &&
        (isIdSearch ? (
          <FoundById key={`id ${query}`} query={query} />
        ) : (
          <Elsewhere key={`new ${query}`} query={query} />
        ))}
    </div>
  );
}
