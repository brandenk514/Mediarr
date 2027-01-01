import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AudioPlayer } from '../lib/audio-player';
import { canSetVolume, type Volume } from '../lib/device-volume';
import { IconButton } from './Button';
import { SoundIcon } from './player-icons';

/** How loud the music is, in the bar and in the full player. */
export function VolumeControl({
  volume,
  player,
  className = '',
}: {
  volume: Volume;
  player: AudioPlayer;
  /** Placement only. */
  className?: string;
}) {
  const { t } = useTranslation();
  const [canChange] = useState(() => canSetVolume(new Audio()));
  const { level, isMuted } = volume;
  const percent = isMuted ? 0 : Math.round(level * 100);
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <IconButton
        label={isMuted ? t('play.unmute') : t('play.mute')}
        // Unmuting at zero would change nothing that anyone can hear.
        onClick={() => player.setVolume({ level: level === 0 ? 0.5 : level, isMuted: !isMuted })}
        className="size-12! rounded-lg! hover:bg-control!"
      >
        <SoundIcon isMuted={isMuted} />
      </IconButton>
      {canChange && (
        <input
          type="range"
          aria-label={t('play.volume')}
          aria-valuetext={t('play.volumeOf', { percent })}
          min={0}
          max={100}
          step={5}
          value={percent}
          onChange={(event) => {
            const next = Number(event.target.value) / 100;
            player.setVolume({ level: next, isMuted: next === 0 });
          }}
          className="h-8 min-w-0 flex-1 cursor-pointer accent-white"
        />
      )}
    </div>
  );
}
