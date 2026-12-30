import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { MusicAlbumTrackDto } from '@mediarr/shared';
import { AudioItemButton, isCurrentItem } from '../components/AudioItemButton';
import { EmptyState } from '../components/states';
import { trackName, useAudio, useAudioState } from '../lib/audio';
import { formatTrackDuration, musicQualityBadgeText } from './music-helpers';

function TrackRow({ track, onPlay }: { track: MusicAlbumTrackDto; onPlay: () => void }) {
  const { t } = useTranslation();
  const isBroken = useAudioState(({ broken }) => broken.has(track.id)) ?? false;
  const isCurrent = useAudioState(isCurrentItem(track.id)) ?? false;
  const isPlayable = useAudio() !== null && track.canPlay;
  const { trackNumber, durationMs, filePath, quality } = track;
  return (
    // The row's cells line up with the other rows of its disc.
    <li
      className={`relative -mx-3 col-span-full grid grid-cols-subgrid items-baseline rounded-md px-3 py-3 ${
        isCurrent ? 'bg-field' : isPlayable ? 'hover:bg-field/60' : ''
      }`}
    >
      <span className="min-w-6.5 text-center text-ink-soft tabular-nums">{trackNumber}</span>
      <span className="text-[17px] leading-snug font-semibold wrap-anywhere">
        {isPlayable ? (
          <AudioItemButton id={track.id} name={trackName(t, track)} onPlay={onPlay} />
        ) : (
          trackName(t, track)
        )}
      </span>
      <span className="text-right text-[15px] text-ink-muted tabular-nums">
        {durationMs !== null && formatTrackDuration(durationMs)}
      </span>
      <span
        className={`text-right text-[15px] ${filePath === null || isBroken ? 'text-accent-ink' : 'text-ink-muted'}`}
      >
        {filePath === null
          ? t('album.tracks.noFile')
          : isBroken
            ? t('listen.broken')
            : (musicQualityBadgeText(quality) ?? t('album.tracks.ungraded'))}
      </span>
    </li>
  );
}

function DiscTracks({
  disc,
  tracks,
  onPlay,
}: {
  disc: number | null;
  tracks: MusicAlbumTrackDto[];
  onPlay: (id: string) => void;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section>
      {disc !== null && (
        <h3 id={headingId} className="text-lg font-bold">
          {t('album.tracks.disc', { number: disc })}
        </h3>
      )}
      <ul
        aria-labelledby={disc === null ? undefined : headingId}
        className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] gap-x-3 sm:gap-x-4"
      >
        {tracks.map((track) => (
          <TrackRow key={track.id} track={track} onPlay={() => onPlay(track.id)} />
        ))}
      </ul>
    </section>
  );
}

/** The Tracks tab of an album (#591), which the server sends in order, disc by disc. */
export function AlbumTracks({
  tracks,
  onPlay,
}: {
  tracks: MusicAlbumTrackDto[];
  /** Plays the track with this id, and then those after it. */
  onPlay: (id: string) => void;
}) {
  const { t } = useTranslation();
  if (tracks.length === 0) return <EmptyState>{t('album.tracks.empty')}</EmptyState>;

  const discs = [...new Set(tracks.map(({ discNumber }) => discNumber))];
  // Only the second disc may be in the library.
  const namesDiscs = discs.length > 1 || discs[0] !== 1;
  return (
    <div className="space-y-6">
      {discs.map((disc) => (
        <DiscTracks
          key={disc}
          disc={namesDiscs ? disc : null}
          onPlay={onPlay}
          tracks={tracks.filter(({ discNumber }) => discNumber === disc)}
        />
      ))}
    </div>
  );
}
