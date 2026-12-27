import { useEffect, type ReactNode } from 'react';
import { ApiError } from '../lib/api';
import { usePageTitle } from '../lib/page-title';
import { useClosePopUp } from '../lib/pop-up';
import { ArtworkImage } from './ArtworkImage';
import { Dialog } from './Dialog';
import { INITIAL_CLASS, PosterInWideTile } from './PosterTile';
import { ErrorState, LoadingState } from './states';

export interface PopUpTitle {
  title: string;
  /** Wide artwork; the upright poster stands in without it. */
  artwork: string | null;
  poster: string | null;
  /** The one main action, such as Play or Get. */
  action?: ReactNode;
  /** Whether it can be watched and what is wrong, if anything. */
  status: string;
  overview: string | null;
  /** Short lines next to the description; the missing ones are left out. */
  facts: (string | null)[];
}

/** The server doesn't know the title, hides it, or can't read its id. */
function isUnknown(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 400);
}

function Artwork({ title, artwork, poster }: PopUpTitle) {
  return (
    <>
      <ArtworkImage
        src={artwork}
        name={title}
        imageClassName="size-full object-cover object-[50%_20%]"
        fallbackClassName={INITIAL_CLASS}
        fallback={poster === null ? undefined : <PosterInWideTile poster={poster} title={title} />}
      />
      <div className="absolute inset-x-0 bottom-0 h-1/3 bg-linear-to-t from-surface to-transparent" />
    </>
  );
}

/**
 * The pop-up of one title (#589), the same for every kind of media: artwork,
 * status, main action, description and facts. `children` are the title's tabs.
 *
 * Give it the title's id as its `key`. When one title opens another, that one
 * then starts at its top with the focus inside.
 */
export function TitlePopUp({
  kind,
  title,
  query,
  loadingText,
  errorText,
  onUnknown,
  children,
}: {
  /** What it is called until its title is known: "Movie". */
  kind: string;
  /** Undefined until it has loaded. */
  title: PopUpTitle | undefined;
  query: { error: unknown; isFetching: boolean; refetch: () => unknown };
  loadingText: string;
  errorText: string;
  /** There is no such title for this user. */
  onUnknown: () => void;
  children: ReactNode;
}) {
  const close = useClosePopUp();
  const name = title?.title ?? kind;
  usePageTitle(name);

  const unknown = isUnknown(query.error);
  useEffect(() => {
    if (unknown) onUnknown();
  }, [unknown, onUnknown]);
  if (unknown) return null;

  return (
    <Dialog
      title={name}
      width="wide"
      onClose={close}
      closeOnOutsideClick
      banner={
        <div className="relative aspect-video overflow-hidden bg-raised sm:aspect-[2.1]">
          {title && <Artwork {...title} />}
        </div>
      }
    >
      {title ? (
        <div className="space-y-8 pt-5">
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
              {title.action}
              <p className="font-semibold">{title.status}</p>
            </div>
            <div className="grid gap-x-10 gap-y-4 sm:grid-cols-[minmax(0,13fr)_minmax(0,7fr)]">
              <div className="space-y-2">
                <h2 className="text-[28px] leading-tight font-bold tracking-[-0.025em] wrap-anywhere">
                  {title.title}
                </h2>
                {title.overview && <p className="text-[17px] leading-relaxed">{title.overview}</p>}
              </div>
              <ul className="space-y-1 text-[15px] text-ink-muted wrap-anywhere sm:pt-1.5">
                {title.facts
                  .filter((fact) => fact !== null)
                  .map((fact) => (
                    <li key={fact}>{fact}</li>
                  ))}
              </ul>
            </div>
          </div>
          {children}
        </div>
      ) : (
        <div className="pt-8">
          {query.error ? (
            <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
              {errorText}
            </ErrorState>
          ) : (
            <LoadingState>{loadingText}</LoadingState>
          )}
        </div>
      )}
    </Dialog>
  );
}
