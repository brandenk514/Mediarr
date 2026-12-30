import type { ComponentProps } from 'react';
import type { ListQuery } from '@mediarr/shared';
import { GRID_PAGE_SIZE, usePagedList } from '../lib/paged-list';
import { LibraryTile } from './LibraryTile';
import { ListSearch } from './ListSearch';
import { PagedRows } from './PagedRows';
import type { PosterTile } from './PosterTile';
import { TileGrid } from './TileGrid';

/** One kind of title in the library, as square, round or book tiles with a search (#594). */
export function TileLibrary<T extends { id: string }>({
  searchLabel,
  queryKey,
  load,
  tile,
  ...texts
}: {
  searchLabel: string;
  queryKey: readonly string[];
  load: (query: ListQuery) => Promise<{ rows: T[]; total: number }>;
  tile: (row: T) => ComponentProps<typeof PosterTile>;
} & Pick<
  ComponentProps<typeof PagedRows<T>>,
  'pagerLabel' | 'error' | 'loading' | 'empty'
>) {
  const list = usePagedList({ queryKey, load, pageSize: GRID_PAGE_SIZE });
  return (
    <>
      <ListSearch label={searchLabel} />
      <PagedRows list={list} {...texts}>
        {(rows) => (
          <TileGrid tiles="narrow">
            {rows.map((row) => (
              <LibraryTile key={row.id} id={row.id} {...tile(row)} />
            ))}
          </TileGrid>
        )}
      </PagedRows>
    </>
  );
}
