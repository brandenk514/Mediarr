import { useTranslation } from 'react-i18next';
import type { DiscoverPersonDto, DiscoverTitleDetailDto } from '@mediarr/shared';
import { ArtworkImage } from './ArtworkImage';
import { DiscoverTile } from './DiscoverTile';
import { TitleSection } from './TitleSection';
import { TmdbNotice } from './TmdbNotice';

/** Two rows of three. */
const MAX_RECOMMENDATIONS = 6;

function Person({ person, role }: { person: DiscoverPersonDto; role: string }) {
  return (
    <li className="flex min-w-0 items-center gap-3">
      <span className="size-12 shrink-0 overflow-hidden rounded-full">
        <ArtworkImage
          src={person.photoUrl}
          name={person.name}
          fallbackClassName="grid size-full place-items-center bg-control font-bold text-ink-soft"
        />
      </span>
      <span className="min-w-0 wrap-anywhere">
        <span className="block font-semibold">{person.name}</span>{' '}
        <span className="block text-sm text-ink-muted">{role}</span>
      </span>
    </li>
  );
}

/** What TMDB adds to a title's pop-up (#342): who made it, and more like it. */
export function TitleExtras({ title }: { title: DiscoverTitleDetailDto }) {
  const { t } = useTranslation();
  const { type, cast, makers, recommendations } = title;
  const makerRole = type === 'movie' ? t('discover.detail.director') : t('discover.detail.creator');
  return (
    <>
      {cast.length + makers.length > 0 && (
        <TitleSection title={t('title.castAndCrew')}>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(12rem,100%),1fr))] gap-x-5 gap-y-4">
            {cast.map((person) => (
              <Person
                key={`cast ${person.tmdbId}`}
                person={person}
                role={person.character ?? t('discover.detail.cast')}
              />
            ))}
            {makers.map((person) => (
              <Person key={`maker ${person.tmdbId}`} person={person} role={makerRole} />
            ))}
          </ul>
        </TitleSection>
      )}
      {recommendations.length > 0 && (
        <TitleSection title={t('title.moreLikeThis')}>
          <ul className="grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3">
            {recommendations.slice(0, MAX_RECOMMENDATIONS).map((other) => (
              <li key={other.tmdbId}>
                <DiscoverTile title={other} />
              </li>
            ))}
          </ul>
        </TitleSection>
      )}
      <TmdbNotice />
    </>
  );
}
