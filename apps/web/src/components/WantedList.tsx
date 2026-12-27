import type { ComponentProps, ReactNode } from 'react';
import { ArtworkImage } from './ArtworkImage';
import { ListRow, ROW_LINK_CLASS, RowList } from './ListRow';
import { PagedRows } from './PagedRows';
import { INITIAL_CLASS, PosterInWideTile } from './PosterTile';
import { TitleLink } from './TitleLink';

/** One list on a Wanted view (#593), such as Missing, with paging of its own. */
export function WantedList<T>({
  title,
  children,
  ...rows
}: Omit<ComponentProps<typeof PagedRows<T>>, 'children'> & {
  /** With the number of rows, once that is known. */
  title: string;
  /** One `WantedRow`, with a key. */
  children: (row: T) => ReactNode;
}) {
  return (
    <section className="space-y-4">
      <h2 className="text-[22px] leading-tight font-bold tracking-[-0.015em]">{title}</h2>
      <PagedRows {...rows}>{(page) => <RowList>{page.map(children)}</RowList>}</PagedRows>
    </section>
  );
}

/** One wanted movie or episode. The whole row opens the title's pop-up. */
export function WantedRow({
  title,
  detail,
  to,
  artwork,
  poster,
  artworkName,
}: {
  title: string;
  detail?: string;
  to: string;
  artwork: string | null;
  /** Stands in when there is no wide artwork, or it doesn't load. */
  poster: string | null;
  /** Whose artwork it is: its first letter shows when there is none. */
  artworkName: string;
}) {
  return (
    <ListRow
      media={
        <span className="block aspect-video w-24 overflow-hidden rounded-[3px] bg-raised sm:w-27">
          <ArtworkImage
            src={artwork}
            name={artworkName}
            fallbackClassName={INITIAL_CLASS}
            fallback={
              poster === null ? undefined : (
                <PosterInWideTile poster={poster} title={artworkName} />
              )
            }
          />
        </span>
      }
      title={
        <TitleLink to={to} className={ROW_LINK_CLASS}>
          {title}
        </TitleLink>
      }
      detail={detail}
    />
  );
}
