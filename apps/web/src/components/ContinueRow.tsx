import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { HomeContinueDto } from '@mediarr/shared';
import { episodeToMark, useNotInterestedButton, usePlayedButton } from '../lib/marks';
import { timeLeftText } from '../lib/play-time';
import { KIND_SHAPE, titleAddress } from '../lib/titles';
import { watchedTitle } from '../lib/watch';
import { CheckIcon, NotInterestedIcon } from './icons';
import { tileProgress } from './LibraryTile';
import { PlayLink } from './PlayLink';
import { PosterTile } from './PosterTile';
import { TILE_WIDTH, TileRow } from './TileRow';

type Item = HomeContinueDto['items'][number];

/** "S1 E4, 12 min left", "Next up, S1 E5" or "48 min left"; the author of a book. */
function captionText(t: TFunction, item: Item): string | undefined {
  const { title, episode } = item;
  const timeLeft = timeLeftText(t, item);
  if (episode !== null) {
    const { seasonNumber: season, episodeNumber } = episode;
    const number = t('play.episode', { season, episode: episodeNumber });
    if (item.positionMs === null) return t('home.continue.nextUp', { episode: number });
    return timeLeft === null ? number : t('home.continue.episodeLeft', { episode: number, timeLeft });
  }
  return timeLeft ?? title.creator ?? undefined;
}

const ROUND_CLASS =
  'grid size-11 cursor-pointer place-items-center rounded-full bg-canvas/85 text-white hover:bg-control aria-disabled:cursor-default aria-disabled:opacity-60';

function ContinueTile({ item }: { item: Item }) {
  const { t } = useTranslation();
  const { title, episode, positionMs, progress, canPlay } = item;
  const { kind, id, title: name } = title;
  const shape = KIND_SHAPE[kind];
  const isBook = kind === 'book';
  // Of a series, only this episode: the next one then takes its place.
  const marked =
    episode === null
      ? name
      : t('home.continue.episodeOf', {
          title: name,
          season: episode.seasonNumber,
          episode: episode.episodeNumber,
        });
  const played = usePlayedButton(
    episode === null
      ? { type: kind, id }
      : episodeToMark(episode.id),
    // The next episode takes the place of this one, and then has its button.
    { name: marked, played: false, markId: id },
  );
  const notInterested = useNotInterestedButton({ type: kind, id }, { name, notInterested: false });
  const watched = canPlay ? watchedTitle(kind, id, episode) : null;
  return (
    <div className={TILE_WIDTH[shape]}>
      <PosterTile
        kind={kind}
        shape={shape}
        title={name}
        artwork={title.artworkUrl}
        poster={title.posterUrl}
        to={titleAddress(kind, id)}
        caption={captionText(t, item)}
        progress={tileProgress(kind, progress)}
        quick={
          <>
            {watched && (
              <PlayLink title={watched} name={marked} isStarted={positionMs !== null} look="cover" />
            )}
            <button
              type="button"
              title={isBook ? t('marks.markRead') : t('marks.markPlayed')}
              aria-label={
                isBook
                  ? t('marks.markReadNamed', { name: marked })
                  : t('marks.markPlayedNamed', { name: marked })
              }
              className={ROUND_CLASS}
              {...played}
            >
              <CheckIcon />
            </button>
            <button
              type="button"
              title={t('marks.notInterested')}
              aria-label={t('marks.notInterestedNamed', { name })}
              className={ROUND_CLASS}
              {...notInterested}
            >
              <NotInterestedIcon />
            </button>
          </>
        }
      />
    </div>
  );
}

/** "Pick up where you left off" on Home (#614): everything the user has started. */
export function ContinueRow({ items }: { items: Item[] }) {
  const { t } = useTranslation();
  return (
    <TileRow title={t('home.continue.title')}>
      {items.map((item) => (
        <ContinueTile key={item.title.id} item={item} />
      ))}
    </TileRow>
  );
}
