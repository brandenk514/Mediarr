import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { buttonClass } from '../components/Button';
import {
  DiscoverSubPage,
  PAGE_HEADING_CLASS,
  SECTION_HEADING_CLASS,
} from '../components/DiscoverSubPage';
import { PEOPLE_GRID_CLASS, PersonItem } from '../components/PersonItem';
import { EmptyState } from '../components/states';
import { TitleLink } from '../components/TitleLink';
import { discoverAddress, useCredits, type VideoType } from '../lib/discover';

function People({ heading, children }: { heading: string; children: ReactNode[] }) {
  const id = useId();
  if (children.length === 0) return null;
  return (
    <section aria-labelledby={id} className="space-y-4">
      <h2 id={id} className={SECTION_HEADING_CLASS}>
        {heading}
      </h2>
      <ul className={PEOPLE_GRID_CLASS}>{children}</ul>
    </section>
  );
}

/** Everyone who worked on a title, at /discover/movie/:id/credits and /discover/series/:id/credits (#524). */
export default function DiscoverCredits({ type }: { type: VideoType }) {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const query = useCredits(type, id);
  const name = query.data?.title.title;
  return (
    <DiscoverSubPage
      key={`${type} ${id}`}
      type={type}
      title={name === undefined ? t('title.castAndCrew') : t('discover.credits.title', { name })}
      query={query}
      loadingText={t('discover.credits.loading')}
      errorText={t('discover.credits.error')}
    >
      {({ title, creators, cast, crew }) => (
        <>
          <header className="space-y-4">
            <h1 className={PAGE_HEADING_CLASS}>
              {t('discover.credits.title', { name: title.title })}
            </h1>
            <TitleLink
              to={discoverAddress(title)}
              className={`${buttonClass()} py-2 text-center wrap-anywhere`}
            >
              {t('title.goTo', { name: title.title })}
            </TitleLink>
          </header>
          {creators.length + cast.length + crew.length === 0 && (
            <EmptyState>{t('discover.credits.empty')}</EmptyState>
          )}
          <People heading={t('discover.credits.creators')}>
            {creators.map((person) => (
              <PersonItem
                key={person.tmdbId}
                person={person}
                role={t('discover.detail.creator')}
              />
            ))}
          </People>
          <People heading={t('discover.detail.cast')}>
            {cast.map((person) => (
              <PersonItem
                key={person.tmdbId}
                person={person}
                role={person.character ?? t('discover.detail.cast')}
              />
            ))}
          </People>
          {crew.map(({ department, people }) => (
            <People key={department} heading={department}>
              {people.map((person) => (
                <PersonItem
                  key={person.tmdbId}
                  person={person}
                  role={person.jobs.join(', ') || department}
                />
              ))}
            </People>
          ))}
        </>
      )}
    </DiscoverSubPage>
  );
}
