import { useTranslation } from 'react-i18next';
import { useAudio, useAudioState } from '../lib/audio';
import type { AudioList } from '../lib/audio-player';
import { Button } from './Button';
import { PlayIcon } from './icons';

/** Plays an album from its start, or goes on with it (#613). */
export function ListenButton({ list }: { list: AudioList }) {
  const { t } = useTranslation();
  const audio = useAudio();
  const isCurrent = useAudioState((state) => state.list?.id === list.id) ?? false;
  const isPlaying = (useAudioState((state) => state.isPlaying) ?? false) && isCurrent;
  if (audio === null) return null;
  return (
    <Button
      variant="play"
      size="large"
      aria-label={
        isPlaying
          ? t('listen.pauseNamed', { name: list.name })
          : t('listen.listenNamed', { name: list.name })
      }
      onClick={() => {
        if (isCurrent) audio.player.toggle();
        else audio.player.start(list);
      }}
    >
      {!isPlaying && <PlayIcon />}
      {isPlaying ? t('play.pause') : t('listen.listen')}
    </Button>
  );
}
