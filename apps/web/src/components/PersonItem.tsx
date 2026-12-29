import { Link } from 'react-router-dom';
import type { DiscoverPersonDto } from '@mediarr/shared';
import { personAddress } from '../lib/discover';
import { ArtworkImage } from './ArtworkImage';

/** The columns of a list of `PersonItem`s. */
export const PEOPLE_GRID_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(min(12rem,100%),1fr))] gap-x-5 gap-y-4';

/** Someone who worked on a title, in a list of them. Leads to their page (#524). */
export function PersonItem({ person, role }: { person: DiscoverPersonDto; role: string }) {
  return (
    <li className="min-w-0">
      <Link
        to={personAddress(person.tmdbId)}
        className="group flex min-w-0 items-center gap-3 rounded-md"
      >
        <span className="size-12 shrink-0 overflow-hidden rounded-full">
          <ArtworkImage
            src={person.photoUrl}
            name={person.name}
            fallbackClassName="grid size-full place-items-center bg-control font-bold text-ink-soft"
          />
        </span>
        <span className="min-w-0 wrap-anywhere">
          <span className="block font-semibold group-hover:underline">{person.name}</span>{' '}
          <span className="block text-sm text-ink-muted">{role}</span>
        </span>
      </Link>
    </li>
  );
}
