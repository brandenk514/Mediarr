import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { IndexerRelease, IndexerSearchResponse } from '@mediarr/shared';
import { Button, buttonClass } from '../components/Button';
import { ListRow, RowList } from '../components/ListRow';
import { ErrorMessage } from '../components/Message';
import { SearchForm } from '../components/SearchForm';
import { LoadingState } from '../components/states';
import { TitleSection } from '../components/TitleSection';
import { grabErrorText, releaseSearchErrorText } from '../lib/error-text';
import { releaseFacts } from '../lib/grab-helpers';

/** Sends a release to the module's download client (#29). For admins only. */
export interface ReleaseGrabCapability {
  grab: (release: IndexerRelease) => Promise<unknown>;
  /** Fires after a successful grab, so the caller can refresh its grab history. */
  onGrabbed?: () => void;
}

/** One release. Each has its own outcome, which stays while others are grabbed. */
function ReleaseRow({
  release,
  isBest,
  grab,
}: {
  release: IndexerRelease;
  /** The one that Mediarr would take by itself. */
  isBest: boolean;
  grab?: ReleaseGrabCapability;
}) {
  const { t } = useTranslation();
  const mutation = useMutation({
    mutationFn: async () => grab?.grab(release),
    onSuccess: () => grab?.onGrabbed?.(),
  });

  const facts = releaseFacts(t, release);
  if (release.category !== null) {
    facts.push(t('releases.category', { category: release.category }));
  }
  const { title: name } = release;

  return (
    <ListRow
      title={name}
      detail={
        <>
          <p>{facts.join(' · ')}</p>
          {mutation.isError && (
            <ErrorMessage className="text-[15px]">{grabErrorText(t, mutation.error)}</ErrorMessage>
          )}
        </>
      }
      status={isBest ? { text: t('releases.best'), tone: 'good' } : undefined}
      actions={
        <>
          {grab !== undefined && (
            // aria-disabled, not disabled: grabbing must not drop the keyboard focus.
            <Button
              variant={mutation.isSuccess ? 'neutral' : 'accent'}
              aria-disabled={mutation.isPending}
              aria-label={
                mutation.isPending
                  ? t('releases.grabbingNamed', { name })
                  : mutation.isSuccess
                    ? t('releases.grabbedNamed', { name })
                    : t('releases.grabNamed', { name })
              }
              onClick={mutation.isPending ? undefined : () => mutation.mutate()}
            >
              {mutation.isPending
                ? t('releases.grabbing')
                : mutation.isSuccess
                  ? t('releases.grabbed')
                  : t('releases.grab')}
            </Button>
          )}
          <a
            href={release.downloadUrl}
            target="_blank"
            rel="noreferrer"
            aria-label={t('releases.downloadNamed', { name })}
            className={buttonClass()}
          >
            {t('releases.download')}
          </a>
        </>
      }
    />
  );
}

/**
 * Release search across the configured indexers (#140). Every user can search
 * and download; with `grab`, each release can also go to the download client.
 */
export function ReleaseSearchPanel({
  initialQuery,
  hint,
  search,
  grab,
  grabElsewhere,
}: {
  /** The prefilled query — the movie's or series' title. */
  initialQuery: string;
  /** How to search for something narrower, with an example. */
  hint: string;
  search: (query: string) => Promise<IndexerSearchResponse>;
  grab?: ReleaseGrabCapability;
  /** Without `grab`: where an admin can do that. */
  grabElsewhere?: string;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState(initialQuery);
  // Wrapped, not referenced directly: react-query hands mutationFn extra
  // arguments, and only the query string belongs to the API call.
  const searchMutation = useMutation({ mutationFn: (q: string) => search(q) });
  const result = searchMutation.data;
  const best = result?.best === undefined ? undefined : result.results[result.best];
  // First, because a search can find more than a hundred.
  const releases =
    best === undefined
      ? (result?.results ?? [])
      : [best, ...(result?.results ?? []).filter((release) => release !== best)];

  return (
    <TitleSection
      title={t('releases.title')}
      note={
        <>
          {grab === undefined ? t('releases.note') : t('releases.noteWithGrab')} {grabElsewhere}{' '}
          {hint}
        </>
      }
    >
      <SearchForm
        label={t('releases.search')}
        query={query}
        onChange={setQuery}
        onSearch={(text) => searchMutation.mutate(text)}
        isBlocked={searchMutation.isPending}
      />

      {searchMutation.isPending && <LoadingState>{t('releases.searching')}</LoadingState>}
      {searchMutation.isError && (
        <ErrorMessage className="text-base">
          {releaseSearchErrorText(t, searchMutation.error)}
        </ErrorMessage>
      )}
      {result !== undefined && result.errors.length > 0 && (
        <p role="status" className="text-[15px] text-accent-ink">
          {t('releases.unanswered', { count: result.errors.length })}
        </p>
      )}
      {result !== undefined && result.results.length === 0 && (
        <p role="status" className="text-ink-soft">
          {t('releases.none')}
        </p>
      )}
      {releases.length > 0 && (
        // A new search starts with new rows, without the outcome of old grabs.
        <RowList key={searchMutation.submittedAt}>
          {releases.map((release, index) => (
            <ReleaseRow
              key={`${release.guid ?? release.downloadUrl}-${index}`}
              release={release}
              isBest={release === best}
              grab={grab}
            />
          ))}
        </RowList>
      )}
    </TitleSection>
  );
}
