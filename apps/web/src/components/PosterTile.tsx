import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { LinkProps } from 'react-router-dom';
import { kindText, type MediaKind } from '../lib/titles';
import { ArtworkImage } from './ArtworkImage';
import { CheckIcon } from './icons';
import { MediaTypeBadge } from './MediaTypeBadge';
import { ProgressTrack } from './ProgressBar';
import { TitleLink } from './TitleLink';
import { ON_HOVER_CLASS, WatchlistCoverButton } from './WatchlistButton';

/**
 * `wide` for TV and movies, `square` for albums, audiobooks and podcasts,
 * `book` for books, `round` for artists and authors.
 */
export type TileShape = 'wide' | 'square' | 'book' | 'round';

const SHAPE_CLASS: Record<TileShape, string> = {
  wide: 'aspect-video rounded-[5px]',
  square: 'aspect-square rounded-[5px]',
  book: 'aspect-2/3 rounded-[5px]',
  round: 'aspect-square rounded-full',
};

const CAPTION_CLASS = {
  plain: 'text-ink-soft',
  notice: 'text-accent-ink',
  problem: 'text-problem',
};

type Caption =
  | { caption?: string; dimmed?: false }
  /** Missing or on the way. The caption has to say which. */
  | { caption: string; dimmed: boolean };

const INITIAL_BASE = 'grid size-full place-items-center bg-control font-bold text-ink-soft';

/** The look of a title's first letter, where it has no artwork at all. */
export const INITIAL_CLASS = `${INITIAL_BASE} text-4xl`;
/** The same for a thumbnail in a list. */
export const SMALL_INITIAL_CLASS = `${INITIAL_BASE} text-xl`;

/** An upright poster in a wide tile: whole, on a blurred copy of itself. */
export function PosterInWideTile({ poster, title }: { poster: string; title: string }) {
  return (
    <span className="relative block size-full overflow-hidden">
      <img
        src={poster}
        alt=""
        loading="lazy"
        className="absolute inset-0 size-full scale-125 object-cover opacity-60 blur-xl"
      />
      <span className="relative block size-full">
        <ArtworkImage
          src={poster}
          name={title}
          imageClassName="size-full object-contain"
          fallbackClassName={INITIAL_CLASS}
        />
      </span>
    </span>
  );
}

/** One title as artwork, filling the width it is given. The whole tile is one link. */
export function PosterTile({
  kind,
  shape,
  title,
  artwork,
  poster = null,
  to,
  state,
  caption,
  captionTone = 'plain',
  captionHasKind = false,
  dimmed = false,
  progress,
  played = false,
  tmdbId = null,
  quick,
  action,
}: Caption & {
  /** Shown as an icon on the artwork, and part of the link's name. */
  kind: MediaKind;
  shape: TileShape;
  title: string;
  artwork: string | null;
  /** For a `wide` tile: stands in when there is no wide artwork, or it doesn't load. */
  poster?: string | null;
  to: string;
  state?: LinkProps['state'];
  captionTone?: keyof typeof CAPTION_CLASS;
  /** The caption is something like "1927 movie", so the link's name need not add the kind. */
  captionHasKind?: boolean;
  progress?: { percent: number; of: 'watched' | 'listened' | 'read' | 'downloaded' };
  /** The user has watched, heard or read it: a check mark on the cover. */
  played?: boolean;
  /** Of a movie or series that has its match: adds the watchlist button (#533). */
  tmdbId?: number | null;
  /** More round buttons on the cover, which show like that one. */
  quick?: ReactNode;
  /** A button below the tile, such as Request. */
  action?: ReactNode;
}) {
  const { t } = useTranslation();
  const isVideo = kind === 'movie' || kind === 'series';
  const saved = isVideo && tmdbId !== null ? { type: kind, tmdbId, title } : null;
  return (
    <div data-tile className="group/tile relative">
      <TitleLink
        to={to}
        state={state}
        className={`group relative block rounded-[5px] ${shape === 'round' ? 'text-center' : ''}`}
      >
        <span
          className={`@container relative block overflow-hidden bg-raised group-hover:shadow-[0_14px_34px_rgba(0,0,0,.65)] motion-safe:transition motion-safe:duration-200 motion-safe:group-hover:scale-105 ${SHAPE_CLASS[shape]}`}
        >
          <span className={`block size-full ${dimmed ? 'brightness-[.62] grayscale-75' : ''}`}>
            <ArtworkImage
              src={artwork}
              name={title}
              fallbackClassName={INITIAL_CLASS}
              fallback={
                poster === null ? undefined : <PosterInWideTile poster={poster} title={title} />
              }
            />
          </span>
          {progress && (
            <span className="absolute inset-x-2.5 bottom-2.5">
              <ProgressTrack
                percent={progress.percent}
                tone={progress.of === 'downloaded' ? 'plain' : 'accent'}
              />
            </span>
          )}
          {played && (
            <span
              aria-hidden="true"
              className="absolute top-2 right-2 grid size-7 place-items-center rounded-full bg-good text-on-accent"
            >
              <CheckIcon />
            </span>
          )}
          <MediaTypeBadge kind={kind} aboveProgress={progress !== undefined} />
        </span>
        <span className="block px-0.5 pt-2.5 text-sm wrap-anywhere">
          <span className="block text-[15px] font-semibold text-ink">{title}</span>{' '}
          {/* The icon in words. A person has none, and the caption tells enough. */}
          {shape !== 'round' && !captionHasKind && (
            <span className="sr-only">{kindText(t, kind, null)}</span>
          )}{' '}
          {caption !== undefined && (
            <span className={`block ${CAPTION_CLASS[captionTone]}`}>{caption}</span>
          )}{' '}
          {progress && (
            <span className="sr-only">
              {Math.round(progress.percent)}% {progress.of}
            </span>
          )}{' '}
          {played && (
            <span className="sr-only">
              {kind === 'book' ? t('marks.markedRead') : t('marks.played')}
            </span>
          )}
        </span>
      </TitleLink>
      {(quick || saved) && (
        <div
          className={`pointer-events-none absolute top-1.5 flex gap-1 ${played ? 'right-10.5' : 'right-1.5'}`}
        >
          {quick && <div className={`flex gap-1 ${ON_HOVER_CLASS}`}>{quick}</div>}
          {saved && <WatchlistCoverButton title={saved} />}
        </div>
      )}
      {action && <div className="mt-2 grid">{action}</div>}
    </div>
  );
}
