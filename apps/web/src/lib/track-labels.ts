import type { PlaybackSessionDto } from '@mediarr/shared';
import type { TFunction } from 'i18next';

/** Names for the audio and subtitles of a video that tell them apart (#611). */

type AudioTrack = PlaybackSessionDto['audio'][number];
type Subtitles = PlaybackSessionDto['subtitles'][number];

export function languageName(language: string, locale: string): string {
  const name = new Intl.DisplayNames(locale, { type: 'language' }).of(language) ?? language;
  // Many languages write them in lower case, except at the beginning.
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

function baseName({ language, name }: AudioTrack | Subtitles, t: TFunction, locale: string): string {
  if (language !== null) return languageName(language, locale);
  return name ?? t('play.unknownLanguage');
}

/** Adds the name in the file to labels that are the same, and then a number. */
function tellApart(tracks: { label: string; name: string | null }[]): string[] {
  const isTwice = (label: string, labels: string[]) =>
    labels.filter((other) => other === label).length > 1;
  const labels = tracks.map(({ label }) => label);
  const named = tracks.map(({ label, name }) =>
    isTwice(label, labels) && name !== null && !label.toLowerCase().includes(name.toLowerCase())
      ? `${label} (${name})`
      : label,
  );
  return named.map((label, index) => {
    if (!isTwice(label, named)) return label;
    const number = named.slice(0, index + 1).filter((other) => other === label).length;
    return number === 1 ? label : `${label} ${number}`;
  });
}

const CHANNELS = new Map([
  [6, '5.1'],
  [7, '6.1'],
  [8, '7.1'],
]);

function channelText(t: TFunction, channels: number | null): string | null {
  if (channels === 1) return t('play.mono');
  if (channels === 2) return t('play.stereo');
  return CHANNELS.get(channels ?? 0) ?? null;
}

const join = (parts: (string | null | false)[]) => parts.filter(Boolean).join(', ');

export function audioLabels(tracks: AudioTrack[], t: TFunction, locale: string): string[] {
  return tellApart(
    tracks.map((track) => ({
      name: track.name,
      label: join([
        baseName(track, t, locale),
        track.commentary && t('play.commentary'),
        track.audioDescription && t('play.audioDescription'),
        channelText(t, track.channels),
      ]),
    })),
  );
}

export function subtitleLabels(tracks: Subtitles[], t: TFunction, locale: string): string[] {
  return tellApart(
    tracks.map((track) => ({
      name: track.name,
      label: join([
        baseName(track, t, locale),
        track.commentary && t('play.commentary'),
        track.forced && t('play.forced'),
        track.hearingImpaired && t('play.hearingImpaired'),
      ]),
    })),
  );
}
