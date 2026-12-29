import type { ComponentProps, ReactNode } from 'react';
import { ArtworkImage } from './ArtworkImage';
import { useGetButton, type Gettable } from './GetButton';
import { ListRow, ROW_LINK_CLASS, RowList } from './ListRow';
import { PagedRows } from './PagedRows';
import { INITIAL_CLASS, PosterInWideTile, SMALL_INITIAL_CLASS } from './PosterTile';
import { TitleLink } from './TitleLink';

/** One list on a Wanted view (#593), such as Missing, with paging of its own. */
export function WantedList<T>({
  title,
  getAll,
  search,
  children,
  ...rows
}: Omit<ComponentProps<typeof PagedRows<T>>, 'children'> & {
  /** With the number of rows, once that is known. */
  title: string;
  /** What `useGetAllButton` returns, where that makes sense. */
  getAll?: { button: ReactNode; note: ReactNode };
  /** A search for this list alone; one that covers several goes above them. */
  search?: ReactNode;
  /** One `WantedRow`, with a key. */
  children: (row: T) => ReactNode;
}) {
  return (
    <section className="space-y-4">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="text-[22px] leading-tight font-bold tracking-[-0.015em]">{title}</h2>
        {getAll?.button}
      </div>
      {getAll?.note}
      {search}
      <PagedRows {...rows}>{(page) => <RowList>{page.map(children)}</RowList>}</PagedRows>
    </section>
  );
}

const ARTWORK = {
  wide: { box: 'aspect-video w-24 sm:w-27', initial: INITIAL_CLASS },
  square: { box: 'aspect-square w-15', initial: SMALL_INITIAL_CLASS },
  book: { box: 'aspect-2/3 w-10.5', initial: SMALL_INITIAL_CLASS },
};

/** One wanted title or a part of it. The whole row opens the title's pop-up. */
export function WantedRow({
  title,
  detail,
  to,
  shape = 'wide',
  artwork,
  poster = null,
  artworkName,
  get,
}: {
  title: string;
  detail?: string;
  to: string;
  shape?: keyof typeof ARTWORK;
  artwork: string | null;
  /** For `wide` artwork: stands in when there is no wide artwork, or it doesn't load. */
  poster?: string | null;
  /** Whose artwork it is: its first letter shows when there is none. */
  artworkName: string;
  get: Omit<Gettable, 'name'>;
}) {
  const { button, note } = useGetButton({ ...get, name: title });
  return (
    <ListRow
      media={
        <span className={`block overflow-hidden rounded-[3px] bg-raised ${ARTWORK[shape].box}`}>
          <ArtworkImage
            src={artwork}
            name={artworkName}
            fallbackClassName={ARTWORK[shape].initial}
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
      detail={
        <>
          {detail}
          {note}
        </>
      }
      actions={button}
    />
  );
}
