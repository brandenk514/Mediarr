import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { albumList, AudioContext, useAudioState } from '../lib/audio';
import { forgetAudio, rememberAudio, rememberedAudio } from '../lib/audio-memory';
import { createAudioPlayer, type AudioPlayer } from '../lib/audio-player';
import { useAuth } from '../lib/auth';
import { watchAt } from '../lib/watch';
import { AudioFull } from './AudioFull';

/** Brings back what was playing before a reload, paused. */
function useMemory(player: AudioPlayer, userId: string | undefined): void {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (userId === undefined) return;
    let isGone = false;
    const forgetPlayer = rememberAudio(player, userId);
    const found = rememberedAudio(userId);
    if (found !== null) {
      const { id } = found.list;
      queryClient
        .fetchQuery({ queryKey: ['music', 'albums', id], queryFn: () => api.musicAlbumDetail(id) })
        .then(
          (detail) => {
            if (isGone) return;
            const list = albumList(t, detail);
            const index = list.items.findIndex(({ title }) => title.id === found.itemId);
            if (index >= 0) player.restore(list, index, found);
          },
          (error: unknown) => {
            // Removed, or its module is hidden. Otherwise the next visit may find it.
            if (!isGone && error instanceof ApiError && error.status === 404) forgetAudio();
          },
        );
    }
    return () => {
      isGone = true;
      // First, so that the same user finds it again.
      forgetPlayer();
      player.stop();
    };
  }, [player, userId, t, queryClient]);
}

/** The keys and buttons that a keyboard, headphones or a lock screen have for media. */
function useMediaKeys(player: AudioPlayer, isActive: boolean): void {
  useEffect(() => {
    if (!isActive || !('mediaSession' in navigator)) return;
    const { mediaSession } = navigator;
    // Without skipping by seconds: an iPhone would show that instead of the next track.
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', player.play],
      ['pause', player.pause],
      ['stop', player.stop],
      ['previoustrack', player.previous],
      ['nexttrack', player.next],
      ['seekto', ({ seekTime }) => player.seek((seekTime ?? 0) * 1000)],
    ];
    function set(action: MediaSessionAction, handler: MediaSessionActionHandler | null): void {
      try {
        mediaSession.setActionHandler(action, handler);
      } catch {
        // This browser doesn't have that one.
      }
    }
    for (const [action, handler] of handlers) set(action, handler);
    return () => {
      for (const [action] of handlers) set(action, null);
      mediaSession.metadata = null;
      mediaSession.playbackState = 'none';
    };
  }, [player, isActive]);

  const list = useAudioState((state) => state.list);
  const index = useAudioState((state) => state.index) ?? 0;
  const item = list?.items[index]; // eslint-disable-line security/detect-object-injection -- a number of our own
  useEffect(() => {
    if (!isActive || !('mediaSession' in navigator) || !list || !item) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      ...{ title: item.name, artist: list.creator, album: list.name },
      artwork: list.artwork ? [{ src: list.artwork }] : [],
    });
  }, [isActive, list, item]);

  const isPlaying = useAudioState((state) => state.isPlaying) ?? false;
  const durationMs = useAudioState((state) => state.durationMs) ?? null;
  // Every few seconds is enough: in between, the lock screen counts by itself.
  const position = useAudioState((state) => Math.floor(state.positionMs / 5_000) * 5) ?? 0;
  useEffect(() => {
    if (!isActive || !('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    if (durationMs === null || durationMs <= 0) return;
    const duration = durationMs / 1000;
    navigator.mediaSession.setPositionState?.({
      ...{ duration, playbackRate: 1 },
      position: Math.min(position, duration),
    });
  }, [isActive, isPlaying, durationMs, position, item]);
}

/** What the player needs from around it, for as long as someone is signed in. */
function Surroundings({ player }: { player: AudioPlayer }) {
  const userId = useAuth().user?.id;
  useMemory(player, userId);
  const hasList = useAudioState((state) => state.list !== null) ?? false;
  // The video player has the media keys to itself. Music goes on while reading.
  const over = watchAt(useLocation())?.title.type;
  useMediaKeys(player, hasList && (over === undefined || over === 'book'));
  useEffect(() => {
    if (!hasList) return;
    const { dataset } = document.documentElement;
    dataset.audioBar = '';
    return () => {
      delete dataset.audioBar;
    };
  }, [hasList]);
  return null;
}

/**
 * Holds the music player (#613) around all pages, so that it plays on while they
 * change, and ends when the user signs out. Its bar is `AudioBar`.
 */
export function AudioPlayerProvider({ children }: { children: ReactNode }) {
  const [player] = useState(createAudioPlayer);
  const { key } = useLocation();
  // Back leads away from the page it was opened on, and closes it.
  const [openAt, setOpenAt] = useState<string | null>(null);
  const value = useMemo(() => ({ player, open: () => setOpenAt(key) }), [player, key]);
  return (
    <AudioContext value={value}>
      {children}
      <Surroundings player={player} />
      <FullPlayer isOpen={openAt === key} onClose={() => setOpenAt(null)} />
    </AudioContext>
  );
}

function FullPlayer({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const hasList = useAudioState((state) => state.list !== null) ?? false;
  return isOpen && hasList ? <AudioFull onClose={onClose} /> : null;
}
