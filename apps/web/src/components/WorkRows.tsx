import { useTranslation } from 'react-i18next';
import { isNew, type WorkType } from '../lib/discover';
import { KIND_SHAPE, type MediaKind } from '../lib/titles';
import { creatorAddress, useWorkSearch } from '../lib/works';
import { PosterTile } from './PosterTile';
import { ErrorState, LoadingState } from './states';
import { TileRow } from './TileRow';
import { WorkTile } from './WorkTile';

/**
 * The albums or books that match a search and are not in the library, and the
 * artists or authors, who lead to theirs (#616). Rows of their own, because
 * they come later than those from TMDB: put in front of tiles that are there
 * already, they would leave their row scrolled away from its start.
 *
 * Give it the text as its `key`. Runs to both edges of the page, like `TileRow`.
 */
export function WorkRows({ type, query }: { type: WorkType; query: string }) {
  const { t } = useTranslation();
  const found = useWorkSearch(type, query);
  const isAlbum = type === 'album';
  if (!found.data) {
    return (
      <div className="px-gutter">
        {found.isError ? (
          <ErrorState onRetry={() => void found.refetch()} isRetrying={found.isFetching}>
            {isAlbum ? t('search.albumsError') : t('search.booksError')}
          </ErrorState>
        ) : (
          <LoadingState>{isAlbum ? t('search.loadingAlbums') : t('search.loadingBooks')}</LoadingState>
        )}
      </div>
    );
  }
  const works = found.data.works.filter(isNew);
  const { creators } = found.data;
  const maker: MediaKind = isAlbum ? 'artist' : 'author';
  return (
    <>
      {works.length > 0 && (
        <TileRow title={isAlbum ? t('search.albums') : t('search.books')} shape={KIND_SHAPE[type]}>
          {works.map((work) => (
            <WorkTile key={work.providerId} work={work} withCreator />
          ))}
        </TileRow>
      )}
      {creators.length > 0 && (
        <TileRow title={isAlbum ? t('search.artists') : t('search.authors')} shape="round">
          {creators.map(({ id, name, note }) => (
            <PosterTile
              key={id}
              kind={maker}
              shape="round"
              title={name}
              artwork={null}
              to={creatorAddress(type, id)}
              caption={note ?? (isAlbum ? t('kinds.artist') : t('kinds.author'))}
            />
          ))}
        </TileRow>
      )}
    </>
  );
}
