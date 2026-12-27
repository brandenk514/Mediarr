import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { manageErrorText } from '../lib/error-text';
import type { TmdbHit, TmdbMatch } from '../lib/tmdb-match';
import { ArtworkImage } from './ArtworkImage';
import { Button } from './Button';
import { ListRow, RowList } from './ListRow';
import { ErrorMessage } from './Message';
import { SearchForm } from './SearchForm';
import { LoadingState } from './states';
import { TitleSection } from './TitleSection';

/** Opens and closes the panel; sits with the other admin controls. */
export function TmdbMatchButton<Hit extends TmdbHit>({ match }: { match: TmdbMatch<Hit> }) {
  const { t } = useTranslation();
  return (
    <Button
      ref={match.buttonRef}
      aria-expanded={match.mode !== null}
      aria-disabled={match.identify.isPending}
      onClick={match.identify.isPending ? undefined : match.toggle}
    >
      {match.tmdbId === null ? t('manage.match.identify') : t('manage.match.replace')}
    </Button>
  );
}

/** Asks before a replacement. Takes the focus: the chosen title may be far below it. */
function Confirmation({
  name,
  note,
  error,
  isSaving,
  onConfirm,
  onCancel,
}: {
  name: string;
  note: string;
  error: string | null;
  isSaving: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), [name]);
  const question = t('manage.match.confirm', { name });
  return (
    <div
      ref={ref}
      role="group"
      aria-label={`${question} ${note}`}
      tabIndex={-1}
      className="scroll-my-20 space-y-3 rounded-lg bg-accent-surface px-4.5 py-4"
    >
      <p>
        <strong>{question}</strong> {note}
      </p>
      {error !== null && <ErrorMessage className="text-base">{error}</ErrorMessage>}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="accent"
          aria-disabled={isSaving}
          onClick={isSaving ? undefined : onConfirm}
        >
          {t('manage.match.replace')}
        </Button>
        {/* Too late to cancel once it is saving, and a failure is shown here. */}
        <Button aria-disabled={isSaving} onClick={isSaving ? undefined : onCancel}>
          {t('manage.match.cancel')}
        </Button>
      </div>
    </div>
  );
}

/** Finds the right TMDB entry for an item and attaches it, or replaces a wrong one. */
export function TmdbMatchPanel<Hit extends TmdbHit>({
  match,
  question,
  note,
  confirmNote,
  hitDate,
}: {
  match: TmdbMatch<Hit>;
  /** Asks what an item without a match is. */
  question: string;
  /** What Mediarr uses the match for. */
  note: string;
  /** What a replacement changes. */
  confirmNote: string;
  /** When a hit came out, as an ISO date. */
  hitDate: (hit: Hit) => string | null;
}) {
  const { t } = useTranslation();
  const chosenRef = useRef<HTMLButtonElement>(null);
  const { mode, pending, search, identify } = match;
  if (mode === null) {
    return null;
  }

  const year = (hit: Hit) => hitDate(hit)?.slice(0, 4) || null;
  const nameOf = (hit: Hit) => {
    const from = year(hit);
    return from === null
      ? hit.title
      : t('manage.match.nameWithYear', { title: hit.title, year: from });
  };
  const failure = identify.isError ? manageErrorText(t, identify.error) : null;

  return (
    <div ref={match.panelRef}>
      <TitleSection
        title={mode === 'replace' ? t('manage.match.choose') : question}
        note={note}
      >
        <SearchForm
          label={t('manage.match.search')}
          query={match.query}
          onChange={match.setQuery}
          onSearch={match.submitSearch}
          isBlocked={search.isPending || identify.isPending}
        />

        {search.isError && (
          <ErrorMessage className="text-base">{manageErrorText(t, search.error)}</ErrorMessage>
        )}
        {search.isPending && <LoadingState>{t('manage.match.searching')}</LoadingState>}
        {mode === 'replace' && pending !== null && (
          <Confirmation
            name={nameOf(pending)}
            note={confirmNote}
            error={failure}
            isSaving={identify.isPending}
            onConfirm={() => match.confirm(pending)}
            onCancel={() => {
              match.cancel();
              chosenRef.current?.focus();
            }}
          />
        )}
        {search.data !== undefined && search.data.length === 0 && (
          <p role="status" className="text-ink-soft">
            {t('manage.match.none')}
          </p>
        )}
        {search.data !== undefined && search.data.length > 0 && (
          <RowList>
            {search.data.map((hit) => (
              <ListRow
                key={hit.tmdbId}
                media={
                  <ArtworkImage
                    src={hit.posterUrl}
                    name={hit.title}
                    imageClassName="h-15 w-10 rounded-[3px] object-cover"
                    fallbackClassName="grid h-15 w-10 place-items-center rounded-[3px] bg-control text-lg font-bold text-ink-soft"
                  />
                }
                title={hit.title}
                detail={
                  <>
                    {year(hit)}
                    {mode === 'identify' &&
                      failure !== null &&
                      identify.variables?.tmdbId === hit.tmdbId && (
                        <ErrorMessage className="text-[15px]">{failure}</ErrorMessage>
                      )}
                  </>
                }
                status={
                  hit.tmdbId === match.tmdbId ? { text: t('manage.match.current') } : undefined
                }
                actions={
                  hit.tmdbId === match.tmdbId ? undefined : (
                    <Button
                      aria-label={
                        mode === 'replace'
                          ? t('manage.match.useNamed', { name: nameOf(hit) })
                          : t('manage.match.identifyNamed', { name: nameOf(hit) })
                      }
                      aria-disabled={identify.isPending}
                      onClick={(event) => {
                        if (identify.isPending) return;
                        chosenRef.current = event.currentTarget;
                        match.choose(hit);
                      }}
                    >
                      {mode === 'replace' ? t('manage.match.use') : t('manage.match.identify')}
                    </Button>
                  )
                }
              />
            ))}
          </RowList>
        )}
      </TitleSection>
    </div>
  );
}
