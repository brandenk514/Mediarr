import { useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { ApiError } from '../lib/api';
import { usePageTitle } from '../lib/page-title';
import { popUpAt, useClosePopUp } from '../lib/pop-up';
import { ArtworkImage } from './ArtworkImage';
import { buttonClass } from './Button';
import { Dialog } from './Dialog';
import { INITIAL_CLASS, PosterInWideTile } from './PosterTile';
import { ErrorState, LoadingState } from './states';

interface WideArtwork {
  /** The upright poster stands in without it. */
  artwork: string | null;
  poster: string | null;
}

/** For music and books: shown whole, on a blurred copy of itself. */
interface Cover {
  cover: string | null;
  /** The shape of the tile with the title's first letter, when there is no cover. */
  shape: 'square' | 'book';
}

export type PopUpTitle = (WideArtwork | Cover) & {
  title: string;
  /** The one main action, such as Play or Get. */
  action?: ReactNode;
  /** Mark as played, Not interested, Watchlist. */
  marks?: ReactNode;
  /** On another site; opens in a new tab. */
  trailerUrl?: string | null;
  /** What became of the action, below it. */
  actionNote?: ReactNode;
  /** Whether it can be watched and what is wrong, if anything. */
  status: string;
  overview: string | null;
  /** Short lines next to the description; the missing ones are left out. */
  facts: (string | null)[];
  /** The page of the artist or author. */
  creator?: { name: string; to: string };
};

/** The server doesn't know the title, hides it, or can't read its id. */
function isUnknown(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 400);
}

function CoverArtwork({ title, cover, shape }: Cover & { title: string }) {
  return (
    <>
      {cover !== null && (
        <img
          src={cover}
          alt=""
          className="absolute inset-0 size-full scale-125 object-cover opacity-60 blur-2xl"
        />
      )}
      <div className="absolute inset-x-0 top-[7%] z-1 flex h-[68%] justify-center">
        <ArtworkImage
          src={cover}
          name={title}
          imageClassName="h-full w-auto max-w-[80%] rounded-[5px] object-contain shadow-[0_14px_34px_rgba(0,0,0,.65)]"
          fallbackClassName={`grid h-full place-items-center rounded-[5px] bg-control text-4xl font-bold text-ink-soft ${
            shape === 'square' ? 'aspect-square' : 'aspect-2/3'
          }`}
        />
      </div>
    </>
  );
}

function WideArtwork({ title, artwork, poster }: WideArtwork & { title: string }) {
  return (
    <ArtworkImage
      src={artwork}
      name={title}
      imageClassName="size-full object-cover object-[50%_20%]"
      fallbackClassName={INITIAL_CLASS}
      fallback={poster === null ? undefined : <PosterInWideTile poster={poster} title={title} />}
    />
  );
}

function Artwork(title: PopUpTitle) {
  return (
    <>
      {'cover' in title ? <CoverArtwork {...title} /> : <WideArtwork {...title} />}
      <div className="absolute inset-x-0 bottom-0 h-1/3 bg-linear-to-t from-surface to-transparent" />
    </>
  );
}

function CreatorLink({ name, to }: { name: string; to: string }) {
  const { t } = useTranslation();
  const page = popUpAt(useLocation())?.page;
  return (
    <Link
      to={to}
      // Opened from that very page, whose way back to its list must survive.
      state={page?.pathname === to ? (page.state as unknown) : undefined}
      className={`${buttonClass()} py-2 text-center wrap-anywhere`}
    >
      {t('title.goTo', { name })}
    </Link>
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
  const { t } = useTranslation();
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
        // On a phone on its side, the main action stays in sight below it.
        <div className="relative aspect-video max-h-[55dvh] w-full overflow-hidden bg-raised sm:aspect-[2.1]">
          {title && <Artwork {...title} />}
        </div>
      }
    >
      {title ? (
        <div className="space-y-8 pt-5">
          <div className="space-y-5">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                {title.action}
                <p className="font-semibold">{title.status}</p>
                {(title.marks || title.trailerUrl) && (
                  <div className="flex flex-wrap gap-1.5 sm:ml-auto">
                    {title.marks}
                    {title.trailerUrl && (
                      <a
                        href={title.trailerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className={buttonClass()}
                      >
                        {t('title.watchTrailer')}
                        <span className="sr-only">{t('title.newTab')}</span>
                      </a>
                    )}
                  </div>
                )}
              </div>
              {title.actionNote}
            </div>
            <div
              className={`grid gap-x-10 gap-y-4 ${
                title.creator ? 'sm:grid-cols-2' : 'sm:grid-cols-[minmax(0,13fr)_minmax(0,7fr)]'
              }`}
            >
              <div className="space-y-2">
                <h2 className="text-[28px] leading-tight font-bold tracking-[-0.025em] wrap-anywhere">
                  {title.title}
                </h2>
                {title.overview && <p className="text-[17px] leading-relaxed">{title.overview}</p>}
              </div>
              <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
                <ul className="min-w-0 space-y-1 text-[15px] text-ink-muted wrap-anywhere sm:pt-1.5">
                  {title.facts
                    .filter((fact) => fact !== null)
                    .map((fact) => (
                      <li key={fact}>{fact}</li>
                    ))}
                </ul>
                {title.creator && <CreatorLink {...title.creator} />}
              </div>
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
