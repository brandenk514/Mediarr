import type { ComponentProps } from 'react';
import { isStarted } from '../lib/play-time';
import { useTileProgress } from '../lib/progress';
import type { MediaKind } from '../lib/titles';
import { watchedTitle } from '../lib/watch';
import { PlayLink } from './PlayLink';
import { PosterTile } from './PosterTile';

const hasProgress = (kind: MediaKind) =>
  kind === 'series' || kind === 'movie' || kind === 'album' || kind === 'book';

/** The tile of a title in the library, with how far the user is in it (#614). */
export function LibraryTile({
  id,
  withPlay = false,
  ...tile
}: Omit<ComponentProps<typeof PosterTile>, 'progress' | 'played' | 'action'> & {
  id: string;
  /** Adds a Play button, if there is something to play. */
  withPlay?: boolean;
}) {
  const { kind, title } = tile;
  const state = useTileProgress(hasProgress(kind) ? kind : null, id);
  const watched = state?.canPlay ? watchedTitle(kind, id, state.episode) : null;
  return (
    <PosterTile
      {...(tile as ComponentProps<typeof PosterTile>)}
      played={state?.played}
      progress={tileProgress(kind, state?.progress)}
      action={
        withPlay &&
        watched && (
          <PlayLink
            title={watched}
            name={title}
            isStarted={isStarted(state!)}
            look="tile"
          />
        )
      }
    />
  );
}

/** The bar on a tile; none for a title that the user is not in the middle of. */
export function tileProgress(
  kind: MediaKind,
  progress: number | null | undefined,
): ComponentProps<typeof PosterTile>['progress'] {
  if (progress == null) return undefined;
  return { percent: progress * 100, of: kind === 'book' ? 'read' : 'watched' };
}
