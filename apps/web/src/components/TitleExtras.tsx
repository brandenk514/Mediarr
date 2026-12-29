import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { DiscoverTitleDetailDto, DiscoverTitleDto } from '@mediarr/shared';
import { collectionAddress, creditsAddress } from '../lib/discover';
import { buttonClass } from './Button';
import { DiscoverTile } from './DiscoverTile';
import { PEOPLE_GRID_CLASS, PersonItem } from './PersonItem';
import { TitleSection } from './TitleSection';
import { TmdbNotice } from './TmdbNotice';

/** Two rows of three. */
const MAX_TITLES = 6;

function SimilarTitles({ heading, titles }: { heading: string; titles: DiscoverTitleDto[] }) {
  if (titles.length === 0) return null;
  return (
    <TitleSection title={heading}>
      <ul className="grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3">
        {titles.slice(0, MAX_TITLES).map((other) => (
          <li key={other.tmdbId}>
            <DiscoverTile title={other} />
          </li>
        ))}
      </ul>
    </TitleSection>
  );
}

/** What TMDB adds to a title's pop-up (#342): its collection, who made it, and more like it. */
export function TitleExtras({ title }: { title: DiscoverTitleDetailDto }) {
  const { t } = useTranslation();
  const { type, cast, makers, collection, recommendations, similar } = title;
  const makerRole = type === 'movie' ? t('discover.detail.director') : t('discover.detail.creator');
  return (
    <>
      {collection && (
        <Link
          to={collectionAddress(collection.tmdbId)}
          className={`${buttonClass()} max-w-full py-2 text-center wrap-anywhere`}
        >
          {t('title.goTo', { name: collection.name })}
        </Link>
      )}
      {cast.length + makers.length > 0 && (
        <TitleSection title={t('title.castAndCrew')}>
          <ul className={PEOPLE_GRID_CLASS}>
            {cast.map((person) => (
              <PersonItem
                key={`cast ${person.tmdbId}`}
                person={person}
                role={person.character ?? t('discover.detail.cast')}
              />
            ))}
            {makers.map((person) => (
              <PersonItem key={`maker ${person.tmdbId}`} person={person} role={makerRole} />
            ))}
          </ul>
          <Link to={creditsAddress(title)} className={`${buttonClass()} mt-2`}>
            {t('title.allCastAndCrew')}
          </Link>
        </TitleSection>
      )}
      <SimilarTitles heading={t('title.moreLikeThis')} titles={recommendations} />
      <SimilarTitles heading={t('title.similar')} titles={similar} />
      <TmdbNotice />
    </>
  );
}
