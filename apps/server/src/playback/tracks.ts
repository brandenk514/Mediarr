import { createHash } from 'node:crypto';
import type { PlaybackPreferences, PlaybackSessionDto } from '@mediarr/shared';
import type { AudioTrack, FileDetails, SubtitleTrack } from '../library-details/details.js';
import { languageTag, sameLanguage } from '../media-files/languages.js';
import type { SubtitleFile, SubtitleFileFormat } from '../media-files/subtitle-files.js';
import { mainAudio } from './formats.js';

/** Which audio and subtitles a title has, and which of them to play (issue #611). */

const TEXT_CODECS = ['ass', 'mov_text', 'ssa', 'subrip', 'text', 'webvtt'];
const PICTURE_CODECS = ['dvb_subtitle', 'dvd_subtitle', 'hdmv_pgs_subtitle', 'xsub'];

/** What a name says, without what it says is not so, such as `Non-Forced`. */
const positive = (name: string | null) =>
  (name ?? '').replace(/\b(?:no|non|not|without)[\s-]+\w+/gi, '');
const saysCommentary = (name: string | null) => /\bcommentary\b/i.test(positive(name));

/**
 * The tracks with a proper language, and with what only their names say: many
 * files have a track called "SDH" or "Commentary" without the mark for it.
 */
export function readTracks(details: FileDetails): FileDetails {
  function read<T extends AudioTrack | SubtitleTrack>(track: T): T {
    const { name, language, commentary } = track;
    const isCommentary = commentary || saysCommentary(name);
    return { ...track, language: languageTag(language), commentary: isCommentary };
  }
  return {
    ...details,
    audio: details.audio.map(read),
    subtitles: details.subtitles.map((track) => ({
      ...read(track),
      forced: track.forced || /\bforced\b/i.test(positive(track.name)),
      hearingImpaired:
        track.hearingImpaired || /\b(?:sdh|cc|hearing impaired)\b/i.test(positive(track.name)),
    })),
  };
}

/** Where the text of subtitles comes from. */
export type SubtitleSource =
  | {
      kind: 'track';
      index: number;
      /** Else ffmpeg makes ASS of it. */
      isAss: boolean;
      videoIndex: number;
      durationMs: number | null;
    }
  | { kind: 'file'; path: string; format: SubtitleFileFormat; language: string | null };

export interface Subtitles {
  dto: PlaybackSessionDto['subtitles'][number];
  /** Null for pictures. */
  source: SubtitleSource | null;
  /** The track to draw into the picture; null for text. */
  picture: SubtitleTrack | null;
}

/** All that can be shown. `canDraw` says whether pictures can be. */
export function listSubtitles(
  details: FileDetails,
  files: readonly SubtitleFile[],
  folder: string,
  canDraw: boolean,
): Subtitles[] {
  const { video, durationMs } = details;
  if (video === null) return [];
  const inside = details.subtitles.flatMap((track): Subtitles[] => {
    const { index, codec, name, commentary, forced, hearingImpaired } = track;
    const isPicture = PICTURE_CODECS.includes(codec ?? '');
    if (isPicture ? !canDraw : !TEXT_CODECS.includes(codec ?? '')) return [];
    return [
      {
        dto: {
          ...{ id: String(index), language: track.language, name },
          ...{ default: track.default, commentary, forced, hearingImpaired, isPicture },
        },
        source: isPicture
          ? null
          : {
              ...{ kind: 'track', index, isAss: codec === 'ass' || codec === 'ssa' },
              ...{ videoIndex: video.index, durationMs },
            },
        picture: isPicture ? track : null,
      },
    ];
  });
  const beside = files.map(({ fileName, format, language, name, forced, hearingImpaired }) => ({
    dto: {
      // The same in the next session, also when another file was added.
      id: `file-${createHash('sha256').update(fileName).digest('hex').slice(0, 16)}`,
      ...{ language, name, default: false, commentary: saysCommentary(name) },
      ...{ forced, hearingImpaired, isPicture: false },
    },
    source: { kind: 'file' as const, path: `${folder}/${fileName}`, format, language },
    picture: null,
  }));
  return [...inside, ...beside];
}

/** The best first: `rank` gives 0 to what fits best. The order of the file decides the rest. */
function best<T>(items: readonly T[], rank: (item: T) => number[]): T | undefined {
  return items
    .map((item) => ({ item, ranks: rank(item) }))
    .sort((a, b) => {
      for (const [index, value] of a.ranks.entries()) {
        const difference = value - b.ranks[index]!; // eslint-disable-line security/detect-object-injection -- an index of our own
        if (difference !== 0) return difference;
      }
      return 0;
    })[0]?.item;
}

export function chooseAudio(
  details: FileDetails,
  asked: number | undefined,
  wanted: PlaybackPreferences['audio'],
): AudioTrack | undefined {
  const main = mainAudio(details);
  const picked = details.audio.find(({ index }) => index === asked);
  if (picked !== undefined || wanted === undefined) return picked ?? main;
  const fitting = details.audio.filter(
    ({ language, commentary }) => !commentary && sameLanguage(language, wanted.language),
  );
  const found = best(fitting, (track) => [
    Number(track.audioDescription !== wanted.audioDescription),
    Number(track.language !== wanted.language),
    // It plays without being converted.
    Number(track !== main),
  ]);
  return found ?? main;
}

export interface SubtitleChoice {
  chosen: Subtitles | null;
  /** To show when nothing is chosen. */
  forced: Subtitles | null;
}

export function chooseSubtitles(
  all: readonly Subtitles[],
  asked: string | null | undefined,
  wanted: PlaybackPreferences['subtitles'],
  audio: AudioTrack | undefined,
): SubtitleChoice {
  const rank = ({ dto, source }: Subtitles) => [
    Number(dto.commentary),
    Number(dto.isPicture),
    // `Film.en.srt` before `Film.en.Signs.srt`.
    Number(source?.kind === 'file' && dto.name !== null),
    Number(!dto.default),
  ];
  const spoken = audio?.language ?? null;
  // Nobody can turn these off, so in doubt only those that the user can read.
  const fitsAudio = (language: string | null) =>
    language === null ||
    (spoken === null
      ? wanted != null && sameLanguage(language, wanted.language)
      : sameLanguage(language, spoken));
  const forced =
    best(
      all.filter(({ dto }) => dto.forced && fitsAudio(dto.language)),
      (entry) => [Number(entry.dto.language !== spoken), ...rank(entry)],
    ) ?? null;
  if (asked !== undefined) {
    return { chosen: all.find(({ dto }) => dto.id === asked) ?? null, forced };
  }
  if (wanted == null) return { chosen: null, forced };
  const fitting = all.filter(
    ({ dto }) => dto.forced === wanted.forced && sameLanguage(dto.language, wanted.language),
  );
  const chosen = best(fitting, (entry) => [
    Number(entry.dto.commentary),
    Number(entry.dto.language !== wanted.language),
    Number(entry.dto.hearingImpaired !== wanted.hearingImpaired),
    ...rank(entry),
  ]);
  return { chosen: chosen ?? null, forced };
}
