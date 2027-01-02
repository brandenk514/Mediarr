import type { ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { kindText, type MediaKind } from '../lib/titles';
import {
  AudiobookIcon,
  BookIcon,
  MovieIcon,
  MusicIcon,
  PodcastIcon,
  SeriesIcon,
} from './icons';

/** Every kind has to be here: a new one gets an icon, or says that it has none. */
const KIND_ICON: Record<MediaKind, ComponentType | null> = {
  series: SeriesIcon,
  movie: MovieIcon,
  album: MusicIcon,
  book: BookIcon,
  audiobook: AudiobookIcon,
  podcast: PodcastIcon,
  // Pictures of people, and the names a book credits.
  artist: null,
  author: null,
  audiobookAuthor: null,
  audiobookSeries: null,
  person: null,
};

/**
 * What type of media a cover is of (#667), in its bottom right corner. The
 * cover is its `relative @container`: a small one gets a smaller icon. For the
 * eye and the pointer only, so whoever shows it also names the type in words.
 */
export function MediaTypeBadge({
  kind,
  aboveProgress = false,
}: {
  kind: MediaKind;
  /** Makes room for a progress bar along the bottom of the cover. */
  aboveProgress?: boolean;
}) {
  const { t } = useTranslation();
  const Icon = KIND_ICON[kind];
  if (Icon === null) return null;
  return (
    <span
      aria-hidden="true"
      title={kindText(t, kind, null)}
      className={`absolute right-1.5 grid size-6 place-items-center rounded-full bg-canvas/85 text-white [&>svg]:size-3.5 @min-[8rem]:right-2 @min-[8rem]:size-7.5 @min-[8rem]:[&>svg]:size-4.25 ${
        aboveProgress ? 'bottom-5' : 'bottom-1.5 @min-[8rem]:bottom-2'
      }`}
    >
      <Icon />
    </span>
  );
}
