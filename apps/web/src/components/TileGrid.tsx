import { Children, type ReactNode } from 'react';

/** A library's wide tiles, in as many columns as `GRID_PAGE_SIZE` fills. */
export function TileGrid({ children }: { children: ReactNode }) {
  return (
    <ul className="grid grid-cols-2 gap-x-3.5 gap-y-6.5 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5 min-[120rem]:grid-cols-6">
      {Children.map(children, (tile) => (
        <li>{tile}</li>
      ))}
    </ul>
  );
}
