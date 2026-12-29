import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import type { DiscoverCreditDto, DiscoverPersonDetailDto } from '@mediarr/shared';
import { ArtworkImage } from '../components/ArtworkImage';
import { Button } from '../components/Button';
import {
  DiscoverSubPage,
  PAGE_HEADING_CLASS,
  SECTION_HEADING_CLASS,
} from '../components/DiscoverSubPage';
import { DiscoverTile } from '../components/DiscoverTile';
import { EmptyState } from '../components/states';
import { TileGrid } from '../components/TileGrid';
import { dateText } from '../lib/dates';
import { usePerson } from '../lib/discover';

/** Fills whole rows in most widths of the grid. Some people have hundreds of titles. */
const TITLES_AT_ONCE = 24;
/** About five lines; a longer biography starts folded. */
const SHORT_BIOGRAPHY = 450;

function Biography({ text }: { text: string }) {
  const { t } = useTranslation();
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const isLong = text.length > SHORT_BIOGRAPHY;
  return (
    <div className="space-y-3">
      <p
        id={id}
        className={`max-w-[80ch] text-[17px] leading-relaxed text-ink-soft ${
          // Folded, the blank lines between paragraphs would take up its room.
          isLong && !isOpen ? 'line-clamp-5' : 'whitespace-pre-line'
        }`}
      >
        {text}
      </p>
      {isLong && (
        <Button aria-expanded={isOpen} aria-controls={id} onClick={() => setIsOpen(!isOpen)}>
          {isOpen ? t('discover.person.readLess') : t('discover.person.readMore')}
        </Button>
      )}
    </div>
  );
}

function Header({ person }: { person: DiscoverPersonDetailDto }) {
  const { t, i18n } = useTranslation();
  const { name, photoUrl, biography, knownFor, birthday, deathday } = person;
  const facts = [
    knownFor,
    birthday && t('discover.person.born', { date: dateText(birthday, i18n.language) }),
    deathday && t('discover.person.died', { date: dateText(deathday, i18n.language) }),
  ].filter((fact) => fact !== null);
  return (
    <header className="flex flex-wrap items-start gap-x-8 gap-y-5">
      <span className="size-28 shrink-0 overflow-hidden rounded-full sm:size-37.5">
        <ArtworkImage
          src={photoUrl}
          name={name}
          // Photos are upright, with the face in the upper part.
          imageClassName="size-full object-cover object-[50%_20%]"
          fallbackClassName="grid size-full place-items-center bg-control text-5xl font-bold text-ink-soft"
        />
      </span>
      <div className="min-w-0 flex-[1_1_18rem] space-y-3">
        <h1 className={PAGE_HEADING_CLASS}>{name}</h1>
        {facts.length > 0 && <p className="text-ink-muted">{facts.join(' · ')}</p>}
        {biography && <Biography text={biography} />}
      </div>
    </header>
  );
}

function Titles({ heading, titles }: { heading: string; titles: DiscoverCreditDto[] }) {
  const { t } = useTranslation();
  const id = useId();
  const [count, setCount] = useState(TITLES_AT_ONCE);
  if (titles.length === 0) return null;
  return (
    <section aria-labelledby={id} className="space-y-4">
      <div className="space-y-1">
        <h2 id={id} className={SECTION_HEADING_CLASS}>
          {heading}
        </h2>
        <p className="text-[15px] text-ink-muted">
          {t('discover.person.titles', { count: titles.length })}
        </p>
      </div>
      <TileGrid>
        {titles.slice(0, count).map((title) => (
          <DiscoverTile key={`${title.type} ${title.tmdbId}`} title={title} note={title.role} />
        ))}
      </TileGrid>
      {count < titles.length && (
        <Button onClick={() => setCount(count + TITLES_AT_ONCE)}>
          {t('discover.browse.showMore')}
        </Button>
      )}
    </section>
  );
}

/** The page of someone who works on movies and series, at /discover/person/:id (#524). */
export default function DiscoverPerson() {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const query = usePerson(id);
  return (
    <DiscoverSubPage
      key={id}
      title={query.data?.name ?? t('kinds.person')}
      query={query}
      loadingText={t('discover.person.loading')}
      errorText={t('discover.person.error')}
    >
      {(person) => {
        const { acting, crew } = person;
        const lists = [
          <Titles key="acting" heading={t('discover.person.acting')} titles={acting} />,
          <Titles key="crew" heading={t('discover.person.crew')} titles={crew} />,
        ];
        // What they are known for comes first; a director may have many small parts.
        if (person.knownFor !== null && person.knownFor !== 'Acting') lists.reverse();
        return (
          <>
            <Header person={person} />
            {lists}
            {acting.length + crew.length === 0 && (
              <EmptyState>{t('discover.person.empty')}</EmptyState>
            )}
          </>
        );
      }}
    </DiscoverSubPage>
  );
}
