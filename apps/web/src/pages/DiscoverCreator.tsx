import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import type { DiscoverWorkDto } from '@mediarr/shared';
import { Button } from '../components/Button';
import {
  DiscoverSubPage,
  PAGE_HEADING_CLASS,
  SECTION_HEADING_CLASS,
} from '../components/DiscoverSubPage';
import { EmptyState } from '../components/states';
import { TileGrid } from '../components/TileGrid';
import { WorkTile } from '../components/WorkTile';
import type { WorkType } from '../lib/discover';
import { useCreator } from '../lib/works';

/** Fills whole rows in most widths of the grid. */
const WORKS_AT_ONCE = 24;

function Works({ heading, works }: { heading: string; works: DiscoverWorkDto[] }) {
  const { t } = useTranslation();
  const id = useId();
  const [count, setCount] = useState(WORKS_AT_ONCE);
  if (works.length === 0) return null;
  return (
    <section aria-labelledby={id} className="space-y-4">
      <div className="space-y-1">
        <h2 id={id} className={SECTION_HEADING_CLASS}>
          {heading}
        </h2>
        <p className="text-[15px] text-ink-muted">{t('works.count', { count: works.length })}</p>
      </div>
      <TileGrid tiles="narrow">
        {works.slice(0, count).map((work) => (
          <WorkTile key={work.providerId} work={work} />
        ))}
      </TileGrid>
      {count < works.length && (
        <Button onClick={() => setCount(count + WORKS_AT_ONCE)}>
          {t('discover.browse.showMore')}
        </Button>
      )}
    </section>
  );
}

/** What an artist or an author has made, at /discover/artist/:id and /discover/author/:id (#616). */
export default function DiscoverCreator({ type }: { type: WorkType }) {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const query = useCreator(type, id);
  const isAlbum = type === 'album';
  return (
    <DiscoverSubPage
      key={`${type} ${id}`}
      type={type}
      title={query.data?.name ?? (isAlbum ? t('kinds.artist') : t('kinds.author'))}
      query={query}
      loadingText={isAlbum ? t('works.artistLoading') : t('works.authorLoading')}
      errorText={isAlbum ? t('works.artistError') : t('works.authorError')}
    >
      {({ name, note, works, isCut }) => (
        <>
          <header className="space-y-3">
            <h1 className={PAGE_HEADING_CLASS}>{name}</h1>
            {note !== null && <p className="text-[17px] text-ink-soft">{note}</p>}
          </header>
          {isAlbum ? (
            <>
              <Works heading={t('works.albums')} works={works.filter(({ kind }) => kind !== 'ep')} />
              <Works heading={t('works.eps')} works={works.filter(({ kind }) => kind === 'ep')} />
            </>
          ) : (
            <Works heading={t('works.books')} works={works} />
          )}
          {works.length === 0 && (
            <EmptyState>{isAlbum ? t('works.noAlbums') : t('works.noBooks')}</EmptyState>
          )}
          {isCut && <p className="text-ink-muted">{t('works.cut')}</p>}
        </>
      )}
    </DiscoverSubPage>
  );
}
