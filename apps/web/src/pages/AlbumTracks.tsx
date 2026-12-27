import { useId } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { MusicTrackDto } from '@mediarr/shared';
import { EmptyState } from '../components/states';
import { formatTrackDuration, musicQualityBadgeText } from './music-helpers';

function trackName(t: TFunction, { title, trackNumber }: MusicTrackDto): string {
  if (title !== null) return title;
  return trackNumber === null
    ? t('album.tracks.unknown')
    : t('album.tracks.number', { number: trackNumber });
}

function TrackRow({ track }: { track: MusicTrackDto }) {
  const { t } = useTranslation();
  const { trackNumber, durationMs, filePath, quality } = track;
  return (
    // The row's cells line up with the other rows of its disc.
    <li className="col-span-full grid grid-cols-subgrid items-baseline py-3">
      <span className="min-w-6.5 text-center text-ink-soft tabular-nums">{trackNumber}</span>
      <span className="text-[17px] leading-snug font-semibold wrap-anywhere">
        {trackName(t, track)}
      </span>
      <span className="text-right text-[15px] text-ink-muted tabular-nums">
        {durationMs !== null && formatTrackDuration(durationMs)}
      </span>
      <span
        className={`text-right text-[15px] ${filePath === null ? 'text-accent-ink' : 'text-ink-muted'}`}
      >
        {filePath === null
          ? t('album.tracks.noFile')
          : (musicQualityBadgeText(quality) ?? t('album.tracks.ungraded'))}
      </span>
    </li>
  );
}

function DiscTracks({ disc, tracks }: { disc: number | null; tracks: MusicTrackDto[] }) {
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
          <TrackRow key={track.id} track={track} />
        ))}
      </ul>
    </section>
  );
}

/** The Tracks tab of an album (#591), which the server sends in order, disc by disc. */
export function AlbumTracks({ tracks }: { tracks: MusicTrackDto[] }) {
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
          tracks={tracks.filter(({ discNumber }) => discNumber === disc)}
        />
      ))}
    </div>
  );
}
