import { useId, useState, type ComponentProps } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { manageErrorText } from '../lib/error-text';
import { usePageTitle } from '../lib/page-title';
import NotFound from '../pages/NotFound';
import { ReleaseSearchPanel } from '../pages/ReleaseSearchPanel';
import { ArtworkImage } from './ArtworkImage';
import { BackToList } from './ListLink';
import { MonitoredSwitch, QualityProfileSelect } from './ManagementControls';
import { ErrorMessage } from './Message';
import { LibraryTile } from './LibraryTile';
import type { PosterTile } from './PosterTile';
import { EmptyState, ErrorState, LoadingState } from './states';
import { TileGrid } from './TileGrid';
import { TitleDetails } from './TitleDetails';
import { SectionHeadingContext } from './TitleSection';

type ProfileProps = ComponentProps<typeof QualityProfileSelect>;

export interface Creator {
  name: string;
  /** Null when there is no picture; the page then does without. */
  picture: string | null;
  monitored: boolean;
  /** How many titles there are, and how many are missing. */
  countText: string;
  titles: ({ id: string } & ComponentProps<typeof PosterTile>)[];
  details: ComponentProps<typeof TitleDetails>['rows'];
  saveMonitored: (monitored: boolean) => Promise<unknown>;
  profile: Pick<ProfileProps, 'profileId' | 'queryKey' | 'load' | 'save'>;
  releases: Pick<ComponentProps<typeof ReleaseSearchPanel>, 'hint' | 'search' | 'grabElsewhere'>;
}

function CreatorBody({
  creator,
  queryKey,
  profileNote,
  empty,
}: {
  creator: Creator;
  queryKey: readonly string[];
  profileNote: string;
  empty: string;
}) {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const noteId = useId();

  function refresh() {
    // This page, and the lists and pop-ups that show the same titles.
    void queryClient.invalidateQueries({ queryKey: ['home'] });
    void queryClient.invalidateQueries({ queryKey: ['calendar'] });
    void queryClient.invalidateQueries({ queryKey: ['search'] });
    return queryClient.invalidateQueries({ queryKey });
  }
  const outcome = {
    onSaved: refresh,
    onError: (error: unknown) =>
      setActionError(error === null ? null : manageErrorText(t, error)),
  };

  return (
    <>
      <header className="space-y-3">
        <div className="flex items-center gap-4 sm:gap-5">
          <ArtworkImage
            src={creator.picture}
            name={creator.name}
            imageClassName="size-16 shrink-0 rounded-full bg-raised object-cover sm:size-20"
            fallbackClassName=""
            fallback={null}
          />
          <h1 className="min-w-0 text-[clamp(2rem,4vw,3.25rem)] leading-tight font-bold tracking-[-0.03em] wrap-anywhere">
            {creator.name}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-x-7 gap-y-3">
          <p className="text-[17px] text-ink-soft">
            {creator.monitored || isAdmin
              ? creator.countText
              : `${creator.countText} · ${t('title.notMonitored')}`}
          </p>
          {isAdmin && (
            <>
              <MonitoredSwitch
                monitored={creator.monitored}
                save={creator.saveMonitored}
                {...outcome}
              />
              <QualityProfileSelect
                {...creator.profile}
                showLabel
                describedBy={noteId}
                {...outcome}
              />
            </>
          )}
        </div>
        {isAdmin && (
          <p id={noteId} className="text-[15px] text-ink-muted">
            {profileNote}
          </p>
        )}
        {actionError !== null && <ErrorMessage className="text-base">{actionError}</ErrorMessage>}
      </header>

      {creator.titles.length === 0 ? (
        <EmptyState>{empty}</EmptyState>
      ) : (
        <TileGrid tiles="narrow">
          {creator.titles.map(({ id, ...tile }) => (
            <LibraryTile key={id} id={id} {...tile} />
          ))}
        </TileGrid>
      )}

      <div className="max-w-[56.25rem] space-y-8 pt-4">
        <SectionHeadingContext value="h2">
          {creator.details.some(({ value }) => value !== null) && (
            <TitleDetails rows={creator.details} />
          )}
          <ReleaseSearchPanel
            initialQuery={creator.name}
            hint={creator.releases.hint}
            search={creator.releases.search}
            grabElsewhere={isAdmin ? creator.releases.grabElsewhere : undefined}
          />
        </SectionHeadingContext>
      </div>
    </>
  );
}

/** The page of an artist or an author (#594). Give it the id as its `key`. */
export function CreatorPage({
  library,
  kind,
  creator,
  query,
  loadingText,
  errorText,
  ...body
}: {
  library: ComponentProps<typeof BackToList>;
  /** What it is called until its name is known: "Artist". */
  kind: string;
  /** Undefined until it has loaded. */
  creator: Creator | undefined;
  query: { error: unknown; isFetching: boolean; refetch: () => unknown };
  loadingText: string;
  errorText: string;
  /** The start of the keys of all queries of its module. */
  queryKey: readonly string[];
  /** Says that the quality profile covers all the titles. */
  profileNote: string;
  /** Shown when there are no titles. */
  empty: string;
}) {
  usePageTitle(creator?.name ?? kind);

  const { error } = query;
  // The server doesn't know it, or can't read its id.
  if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
    return <NotFound />;
  }
  return (
    <div className="space-y-6 pt-2">
      <BackToList {...library} />
      {creator ? (
        <CreatorBody creator={creator} {...body} />
      ) : error ? (
        <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
          {errorText}
        </ErrorState>
      ) : (
        <LoadingState>{loadingText}</LoadingState>
      )}
    </div>
  );
}
