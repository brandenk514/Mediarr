import { Children, type ReactNode } from 'react';

const COLUMNS = {
  wide: 'grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5 min-[120rem]:grid-cols-6',
  /** Square, round and book tiles. */
  narrow:
    'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 min-[140rem]:grid-cols-10',
};

/** A library's tiles, in as many columns as `GRID_PAGE_SIZE` fills. */
export function TileGrid({
  tiles = 'wide',
  children,
}: {
  tiles?: keyof typeof COLUMNS;
  children: ReactNode;
}) {
  return (
    <ul className={`grid gap-x-3.5 gap-y-6.5 ${COLUMNS[tiles]}`}>
      {Children.map(children, (tile) => (
        <li>{tile}</li>
      ))}
    </ul>
  );
}
