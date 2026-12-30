import { useTranslation } from 'react-i18next';
import { useAudio, useAudioState } from '../lib/audio';
import type { AudioState } from '../lib/audio-player';

export const isCurrentItem =
  (id: string) =>
  ({ list, index }: AudioState): boolean =>
    list?.items[index]?.title.id === id; // eslint-disable-line security/detect-object-injection -- a number of our own

/**
 * The name of a track in a list, which plays it (#613). A click anywhere in the
 * row counts, so the row has to be `relative`.
 */
export function AudioItemButton({
  id,
  name,
  onPlay,
}: {
  id: string;
  name: string;
  /** For a track that is not the current one. */
  onPlay: () => void;
}) {
  const { t } = useTranslation();
  const player = useAudio()?.player;
  const isCurrent = useAudioState(isCurrentItem(id)) ?? false;
  const isPlaying = useAudioState((state) => state.isPlaying) ?? false;
  return (
    <button
      type="button"
      aria-label={
        isCurrent && isPlaying ? t('listen.pauseNamed', { name }) : t('play.playNamed', { name })
      }
      aria-current={isCurrent || undefined}
      onClick={() => {
        if (isCurrent) player?.toggle();
        else onPlay();
      }}
      className={`cursor-pointer text-left wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:outline-3 focus-visible:after:-outline-offset-3 focus-visible:after:outline-ink ${
        isCurrent ? 'text-accent-ink' : ''
      }`}
    >
      {name}
    </button>
  );
}
