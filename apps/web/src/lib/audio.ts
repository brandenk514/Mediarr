import { createContext, use, useCallback, useSyncExternalStore } from 'react';
import type { TFunction } from 'i18next';
import type { MusicAlbumDetailDto, MusicTrackDto } from '@mediarr/shared';
import type { AudioList, AudioPlayer, AudioState } from './audio-player';

/** Where the pages reach the music player (#613); `AudioPlayerProvider` holds it. */
export interface AudioContextValue {
  player: AudioPlayer;
  /** Shows the player over the whole window. */
  open: () => void;
}

export const AudioContext = createContext<AudioContextValue | null>(null);

/** Null without an `AudioPlayerProvider`. */
export const useAudio = () => use(AudioContext);

const nothing = () => () => undefined;

/**
 * One thing about the player, such as `(state) => state.isPlaying`. The position
 * changes several times a second, so pick no more than you show, and nothing
 * that is made anew each time.
 */
export function useAudioState<Value>(pick: (state: AudioState) => Value): Value | undefined {
  const player = useAudio()?.player;
  const subscribe = useCallback(
    (listener: () => void) => (player ? player.subscribe(listener) : nothing()),
    [player],
  );
  return useSyncExternalStore(subscribe, () => (player ? pick(player.getState()) : undefined));
}

export function trackName(
  t: TFunction,
  { title, trackNumber }: Pick<MusicTrackDto, 'title' | 'trackNumber'>,
): string {
  if (title !== null) return title;
  return trackNumber === null
    ? t('album.tracks.unknown')
    : t('album.tracks.number', { number: trackNumber });
}

export function albumList(
  t: TFunction,
  { album, artistName, tracks }: MusicAlbumDetailDto,
): AudioList {
  return {
    ...{ type: 'album', id: album.id, name: album.title },
    creator: artistName,
    artwork: album.artworkUrl,
    items: tracks.map((track) => ({
      title: { type: 'track', id: track.id },
      name: trackName(t, track),
      number: track.trackNumber,
      durationMs: track.durationMs,
      canPlay: track.canPlay,
    })),
  };
}
