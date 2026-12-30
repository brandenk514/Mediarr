import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import type { DiscoverTitleDto } from '@mediarr/shared';
import { ArtworkImage } from '../components/ArtworkImage';
import { DiscoverSubPage, PAGE_HEADING_CLASS } from '../components/DiscoverSubPage';
import { ListRow, ROW_LINK_CLASS, RowList } from '../components/ListRow';
import { PosterInWideTile, SMALL_INITIAL_CLASS } from '../components/PosterTile';
import { RequestButton } from '../components/RequestButton';
import { EmptyState } from '../components/states';
import { TitleLink } from '../components/TitleLink';
import { useTitleRequest } from '../lib/requests';
import { captionText, discoverAddress, isNew, statusText, useCollection } from '../lib/discover';

function Movie({ movie }: { movie: DiscoverTitleDto }) {
  const { t, i18n } = useTranslation();
  const { title, posterUrl, status } = movie;
  const { requestedText } = useTitleRequest(movie);
  return (
    <ListRow
      media={
        <span className="block aspect-video w-24 overflow-hidden rounded-[5px] bg-raised sm:w-40">
          <ArtworkImage
            src={movie.backdropUrl}
            name={title}
            fallbackClassName={SMALL_INITIAL_CLASS}
            fallback={posterUrl && <PosterInWideTile poster={posterUrl} title={title} />}
          />
        </span>
      }
      title={
        <TitleLink to={discoverAddress(movie)} className={ROW_LINK_CLASS}>
          {title}
        </TitleLink>
      }
      detail={captionText(t, i18n.language, movie)}
      status={{
        text: requestedText ?? statusText(t, status),
        tone: status === 'available' ? 'good' : 'plain',
      }}
      actions={isNew(movie) && <RequestButton title={movie} look="row" />}
    />
  );
}

/** A film series with all of its movies, at /discover/collection/:id (#524). */
export default function DiscoverCollection() {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const query = useCollection(id);
  return (
    <DiscoverSubPage
      key={id}
      type="movie"
      title={query.data?.name ?? t('discover.collection.kind')}
      query={query}
      loadingText={t('discover.collection.loading')}
      errorText={t('discover.collection.error')}
    >
      {({ name, overview, titles }) => (
        <>
          <header className="max-w-[45rem] space-y-3">
            <h1 className={PAGE_HEADING_CLASS}>{name}</h1>
            {overview && <p className="text-[17px] leading-relaxed text-ink-soft">{overview}</p>}
            {titles.length > 0 && (
              <p className="text-ink-muted">
                {t('discover.collection.count', {
                  count: titles.length,
                  tracked: titles.filter((movie) => !isNew(movie)).length,
                })}
              </p>
            )}
          </header>
          {titles.length === 0 ? (
            <EmptyState>{t('discover.collection.empty')}</EmptyState>
          ) : (
            <div className="max-w-[56.25rem]">
              <RowList>
                {titles.map((movie) => (
                  <Movie key={movie.tmdbId} movie={movie} />
                ))}
              </RowList>
            </div>
          )}
        </>
      )}
    </DiscoverSubPage>
  );
}
