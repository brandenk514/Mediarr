import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { albumList, useAudio, useAudioState } from '../lib/audio';
import type { AudioList } from '../lib/audio-player';
import { manageErrorText } from '../lib/error-text';
import { useShowToast } from '../lib/toast';
import { Button, type ButtonSize } from './Button';
import { PlayIcon } from './icons';

function ListenOrPause({
  id,
  name,
  size,
  isBusy = false,
  onStart,
}: {
  id: string;
  name: string;
  size: ButtonSize;
  isBusy?: boolean;
  onStart: () => void;
}) {
  const { t } = useTranslation();
  const audio = useAudio();
  const isCurrent = useAudioState((state) => state.list?.id === id) ?? false;
  const isPlaying = (useAudioState((state) => state.isPlaying) ?? false) && isCurrent;
  if (audio === null) return null;
  return (
    <Button
      variant="play"
      size={size}
      aria-disabled={isBusy}
      aria-label={
        isPlaying
          ? t('listen.pauseNamed', { name })
          : t('listen.listenNamed', { name })
      }
      onClick={() => {
        if (isBusy) return;
        if (isCurrent) audio.player.toggle();
        else onStart();
      }}
    >
      {!isPlaying && size === 'large' && <PlayIcon />}
      {isPlaying ? t('play.pause') : t('listen.listen')}
    </Button>
  );
}

/** Plays an album from its start, or goes on with it (#613). */
export function ListenButton({ list }: { list: AudioList }) {
  const audio = useAudio();
  return (
    <ListenOrPause
      id={list.id}
      name={list.name}
      size="large"
      onStart={() => audio?.player.start(list)}
    />
  );
}

/** The same in a list of titles, which doesn't know the tracks yet. */
export function AlbumListenButton({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation();
  const audio = useAudio();
  const queryClient = useQueryClient();
  const show = useShowToast();
  const [isBusy, setIsBusy] = useState(false);
  async function start() {
    // Now, as the browser no longer counts this as a click once the album is here.
    audio?.player.unlock();
    setIsBusy(true);
    try {
      const detail = await queryClient.fetchQuery({
        queryKey: ['music', 'albums', id],
        queryFn: () => api.musicAlbumDetail(id),
      });
      audio?.player.start(albumList(t, detail));
    } catch (error) {
      show({ text: manageErrorText(t, error) });
    }
    setIsBusy(false);
  }
  return (
    <ListenOrPause id={id} name={name} size="normal" isBusy={isBusy} onStart={() => void start()} />
  );
}
