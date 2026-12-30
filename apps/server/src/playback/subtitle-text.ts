import type { PlaybackCue } from '@mediarr/shared';
import type { SubtitleFileFormat } from '../media-files/subtitle-files.js';

/**
 * Reads subtitles that are text (issue #611). Files come from strangers, so all
 * that is left of them is plain text: no markup, no positions and no fonts.
 */

/** Encodings from before UTF-8, by language. All others are taken for Western. */
const OLD_ENCODINGS: [encoding: string, languages: string[]][] = [
  ['windows-1250', ['bs', 'cs', 'hr', 'hu', 'pl', 'ro', 'sk', 'sl', 'sq']],
  ['windows-1251', ['be', 'bg', 'mk', 'ru', 'sr', 'uk']],
  ['windows-1253', ['el']],
  ['windows-1254', ['tr']],
  ['windows-1255', ['he']],
  ['windows-1256', ['ar', 'fa', 'ur']],
  ['windows-1257', ['et', 'lt', 'lv']],
  ['windows-1258', ['vi']],
  ['windows-874', ['th']],
  ['shift_jis', ['ja']],
  ['euc-kr', ['ko']],
  ['gb18030', ['zh']],
];

export function decodeSubtitles(content: Uint8Array, language: string | null): string {
  // The decoder drops the mark itself.
  if (content[0] === 0xff && content[1] === 0xfe) return new TextDecoder('utf-16le').decode(content);
  if (content[0] === 0xfe && content[1] === 0xff) return new TextDecoder('utf-16be').decode(content);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    const [spoken = ''] = (language ?? '').split('-');
    const old = OLD_ENCODINGS.find(([, languages]) => languages.includes(spoken));
    return new TextDecoder(old?.[0] ?? 'windows-1252').decode(content);
  }
}

// eslint-disable-next-line security/detect-unsafe-regex -- each part has a separator of its own, and ends after three digits
const CLOCK = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/;

function clockMs(text: string): number | null {
  const [, hours = '0', minutes, seconds, fraction = ''] = CLOCK.exec(text) ?? [];
  if (minutes === undefined) return null;
  const whole = (Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds);
  return whole * 1000 + Number(fraction.padEnd(3, '0'));
}

const ENTITIES = new Map([
  ['&amp;', '&'],
  ['&gt;', '>'],
  ['&lrm;', '\u200e'],
  ['&lt;', '<'],
  ['&nbsp;', ' '],
  ['&rlm;', '\u200f'],
]);
/** Those of SRT, those of WebVTT, and times in the middle of a line. */
// eslint-disable-next-line security/detect-unsafe-regex -- nothing in it can match in two ways
const TAGS = /<\/?(?:b|c|font|i|lang|rt|ruby|s|u|v)(?:[\s.][^<>]*)?>|<[\d:.]+>/gi;
/** Such as `{\an8}`, which many SRT files borrow from ASS. */
const OVERRIDES = /\{\\[^{}]*\}/g;

function parseBlocks(content: string, format: 'srt' | 'vtt'): PlaybackCue[] {
  const cues: PlaybackCue[] = [];
  let current: { startMs: number; endMs: number; lines: string[] } | null = null;
  function finish(): void {
    if (current === null) return;
    const { startMs, endMs, lines } = current;
    let text = lines.join('\n').replace(TAGS, '').replace(OVERRIDES, '');
    if (format === 'vtt') text = text.replace(/&[a-z]+;/g, (name) => ENTITIES.get(name) ?? name);
    cues.push({ startMs, endMs, text });
    current = null;
  }
  for (const line of content.split(/\r\n|\r|\n/)) {
    const [before = '', after] = line.split('-->');
    const startMs = after === undefined ? null : clockMs(before.trim());
    const endMs = after === undefined ? null : clockMs(after.trim().split(/\s/)[0]!);
    if (startMs !== null && endMs !== null) {
      // Without the empty line, the number of this one ended up in the one before.
      if (current !== null && /^\s*\d+\s*$/.test(current.lines.at(-1) ?? '')) current.lines.pop();
      finish();
      current = { startMs, endMs, lines: [] };
    } else if (line.trim() === '') finish();
    else current?.lines.push(line);
  }
  finish();
  return cues;
}

/**
 * The text of an ASS line, without its instructions and the shapes that some draw.
 * All that ASS has in braces is hidden. In a line that ffmpeg made of another
 * format, braces without a backslash are part of the text, such as `{sighs}`.
 */
function assText(value: string, isConverted: boolean): string {
  let isDrawing = false;
  let text = '';
  const parts = value.split(isConverted ? /(\{\\[^{}]*\})/ : /(\{[^{}]*\})/);
  for (const [index, part] of parts.entries()) {
    // What `split` was told to split at has the odd numbers.
    if (index % 2 === 1) {
      for (const [, scale] of part.matchAll(/\\p(\d{1,3})/g)) isDrawing = Number(scale) > 0;
    } else if (!isDrawing) text += part;
  }
  // Some versions of ffmpeg mark such braces.
  if (isConverted) text = text.replace(/\\([{}])/g, '$1');
  return text.replaceAll('\\N', '\n').replaceAll('\\n', ' ').replaceAll('\\h', ' ');
}

function parseAss(content: string, isConverted: boolean): PlaybackCue[] {
  const cues: PlaybackCue[] = [];
  let columns = 'layer,start,end,style,name,marginl,marginr,marginv,effect,text'.split(',');
  let isInEvents = false;
  for (const line of content.split(/\r\n|\r|\n/)) {
    if (line.startsWith('[')) isInEvents = line.trim().toLowerCase() === '[events]';
    if (!isInEvents) continue;
    const colon = line.indexOf(':');
    const kind = line.slice(0, Math.max(0, colon)).trim().toLowerCase();
    const rest = line.slice(colon + 1);
    if (kind === 'format') columns = rest.toLowerCase().split(',').map((name) => name.trim());
    if (kind !== 'dialogue') continue;
    const values = rest.split(',');
    const startMs = clockMs(values[columns.indexOf('start')]?.trim() ?? '');
    const endMs = clockMs(values[columns.indexOf('end')]?.trim() ?? '');
    if (startMs === null || endMs === null) continue;
    // The text comes last, and may hold commas itself.
    cues.push({ startMs, endMs, text: assText(values.slice(columns.length - 1).join(','), isConverted) });
  }
  return cues;
}

/** Longer ones are not meant to be read. */
const MAX_TEXT_LENGTH = 1_000;
/** Signs that move are written as one line for each picture. */
const SAME_WITHIN_MS = 100;

function tidy(cues: readonly PlaybackCue[]): PlaybackCue[] {
  const sorted = cues
    .map(({ startMs, endMs, text }) => {
      const lines = text.split('\n').map((line) => line.trim());
      return { startMs, endMs, text: lines.filter(Boolean).join('\n').slice(0, MAX_TEXT_LENGTH) };
    })
    .filter(({ startMs, endMs, text }) => endMs > startMs && text !== '')
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const result: PlaybackCue[] = [];
  const latest = new Map<string, PlaybackCue>();
  for (const cue of sorted) {
    const same = latest.get(cue.text);
    // Also one text in several layers, such as for its shadow.
    if (same !== undefined && cue.startMs <= same.endMs + SAME_WITHIN_MS) {
      same.endMs = Math.max(same.endMs, cue.endMs);
      continue;
    }
    latest.set(cue.text, cue);
    result.push(cue);
  }
  return result;
}

/** `converted` is ASS that ffmpeg made of subtitles in another format. */
export function parseSubtitles(
  content: string,
  format: SubtitleFileFormat | 'converted',
): PlaybackCue[] {
  return tidy(
    format === 'srt' || format === 'vtt'
      ? parseBlocks(content, format)
      : parseAss(content, format === 'converted'),
  );
}
