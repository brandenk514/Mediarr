import { baseName, parseEpisodePath, stripExtension } from './filename.js';
import { compactTitle, plainFileName, type SeriesName } from './series-name.js';

/**
 * Which episode a file's name says it is (M25, issue #641). `parseEpisodePath`
 * reads the usual forms for the download import too; this adds what only a
 * library needs: dates, numbers without a season, and repeated tokens. Pure
 * logic, no I/O.
 */
export type EpisodeNumbering =
  | { kind: 'numbered'; season: number; episodes: number[] }
  /** YYYY-MM-DD */
  | { kind: 'date'; date: string }
  /**
   * A number whose season the name does not say. `certain` when nothing but a
   * number can be meant: "05 - Title", not "100 Days Later". The season is
   * there when the name has it apart from the number: "Frieren S2 - 05".
   */
  | { kind: 'bare'; season: number | null; episodes: number[]; certain: boolean };

/** Every disc has files with these names, so their numbers say nothing. */
const DISC_FILE = /^(?:(?:video_ts|vts_\d{2}_\d)\.vob|\d{5}\.(?:m2ts|mts))$/i;
const DATE = /(?<!\d)((?:19|20)\d{2})[\s-](0[1-9]|1[0-2])[\s-](0[1-9]|[12]\d|3[01])(?!\d)/;
const TOKEN = /(?<![a-z])s(\d{1,3})\s?e(\d{1,4})(?!\d)|(?<![\da-z])(\d{1,2})x(\d{2,3})(?![\da-z])/gi;
const SHORTHAND_RANGE = /(?<![\da-z])(\d{1,2})x(\d{2,3})-(\d{2,3})(?![\da-z])/i;
/** "S01E07 100 Percent": the number belongs to the title, unless it is the next episode. */
const NUMBER_AFTER_EPISODE = /(?<=\de(\d{1,4}))\s(\d{1,3})(?![\da-z])/i;
const EPISODE_WORD =
  // eslint-disable-next-line security/detect-unsafe-regex -- every number in it is short, and nothing in it repeats
  /(?<![\da-z])(?:[eé]pisode|episodio|folge|aflevering|avsnitt|ep|e)\s?(\d{1,4})(?:v\d)?(?:-(?:[eé]pisode\s?|ep?)?(\d{1,4})(?:v\d)?)?(?![\da-z])/i;
// eslint-disable-next-line security/detect-unsafe-regex -- anchored, and every number in it is short
const LEADING_NUMBER = /^(\d{1,4})(?:v\d)?(?:-(\d{1,4}))?(?![\da-z-])/i;
const SEASON_APART = /(?<![\da-z])(?:(?:season\s?|s)(\d{1,2})|(\d)(?:st|nd|rd|th)\sseason)(?![\da-z])/i;
const DASHED_NUMBER = /\s-\s(\d{1,4})(?:v\d)?(?=\s-\s|$)/gi;
/** A recap between two episodes: "12.5". */
const HALF_NUMBER = /(?<![\d.])\d{1,4}\.5(?![\da-z])/i;
const MAX_RANGE = 50;
/** Two or three episodes share a file. More is a title: "05-24 Hours". */
const MAX_BARE_RANGE = 2;

function isCodec(episodes: readonly number[]): boolean {
  return episodes.length === 1 && (episodes[0] === 264 || episodes[0] === 265);
}

function range(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

/** "S01E01.S01E02", "1x01-1x02" and "1x01-02". */
function repeatedTokens(text: string): EpisodeNumbering | null {
  const short = SHORTHAND_RANGE.exec(text);
  if (short !== null) {
    const [first, last] = [Number(short[2]), Number(short[3])];
    // Without a second "1x" it may be a title: "1x05-24 Hours".
    if (last > first && last - first <= MAX_BARE_RANGE) {
      return { kind: 'numbered', season: Number(short[1]), episodes: range(first, last) };
    }
  }
  const tokens = [...text.matchAll(TOKEN)];
  const [head, ...others] = tokens;
  if (head === undefined || others.length === 0) return null;
  const season = Number(head[1] ?? head[3]);
  let last = Number(head[2] ?? head[4]);
  let end = head.index + head[0].length;
  const episodes = new Set([last]);
  for (const token of others) {
    const between = text.slice(end, token.index);
    const episode = Number(token[2] ?? token[4]);
    if (Number(token[1] ?? token[3]) !== season || !/^[\s-]*$/.test(between)) return null;
    if (between.includes('-') && episode > last && episode - last <= MAX_RANGE) {
      for (const covered of range(last, episode)) episodes.add(covered);
    }
    episodes.add(episode);
    last = episode;
    end = token.index + token[0].length;
  }
  return { kind: 'numbered', season, episodes: [...episodes] };
}

/** Cuts the title of the series off the front, so that "24 - 05" is episode 5 of "24". */
function withoutTitle(text: string, series: SeriesName | null): string {
  const titles = new Set(series?.claims.map(({ title }) => compactTitle(title)));
  if (series !== null) titles.add(compactTitle(series.written));
  let longest = 0;
  for (const match of text.matchAll(/\s|$/g)) {
    if (titles.has(compactTitle(text.slice(0, match.index)))) longest = match.index;
  }
  return text.slice(longest).replace(/^[\s-]+/, '');
}

function bareNumber(name: string, series: SeriesName | null): EpisodeNumbering | null {
  if (HALF_NUMBER.test(name)) return null;
  const plain = name
    .replaceAll(/\[[^[\]]*\]|\([^()]*\)/g, ' ')
    .replaceAll(/[._+]/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
  const text = withoutTitle(plain, series);
  const apart = SEASON_APART.exec(text);
  const season = apart === null ? null : Number(apart[1] ?? apart[2]);
  const word = EPISODE_WORD.exec(text);
  if (word !== null) {
    const first = Number(word[1]);
    const last = Number(word[2] ?? word[1]);
    const isRange = last > first && last - first <= MAX_BARE_RANGE;
    return { kind: 'bare', season, episodes: range(first, isRange ? last : first), certain: true };
  }
  const found = new Map<number, { episodes: number[]; certain: boolean }>();
  const lead = LEADING_NUMBER.exec(text);
  if (lead !== null) {
    const first = Number(lead[1]);
    const last = Number(lead[2] ?? lead[1]);
    if (last >= first && last - first <= MAX_BARE_RANGE) {
      const certain = /^(?:\s-\s|$)/.test(text.slice(lead[0].length));
      found.set(first, { episodes: range(first, last), certain });
    }
  }
  for (const match of text.matchAll(DASHED_NUMBER)) {
    const value = Number(match[1]);
    if (!found.has(value)) found.set(value, { episodes: [value], certain: true });
  }
  const [only, ...others] = [...found];
  if (only === undefined || others.length > 0) return null;
  const isYear = only[0] >= 1900 && only[0] < 2100;
  return isYear ? null : { kind: 'bare', season, ...only[1] };
}

/** `series` is what the folder or the file calls the series, whose title may hold a number. */
export function readNumbering(path: string, series: SeriesName | null): EpisodeNumbering | null {
  if (DISC_FILE.test(baseName(path))) return null;
  const name = stripExtension(plainFileName(path));
  const text = name.replaceAll(/[._+]+/g, ' ').trim();
  const repeated = repeatedTokens(text);
  if (repeated !== null) return repeated;
  const extra = NUMBER_AFTER_EPISODE.exec(text);
  const isTitle = extra !== null && Number(extra[2]) !== Number(extra[1]) + 1;
  // The parser reads a path, and a title may hold a dot or none.
  const parsed = parseEpisodePath(`${isTitle ? text.slice(0, extra.index) : text}.mkv`);
  if (parsed.kind === 'unparsed' && parsed.reason === 'ambiguous') return null;
  const numbered =
    parsed.kind === 'parsed'
      ? ({ kind: 'numbered', season: parsed.seasonNumber, episodes: parsed.episodes } as const)
      : null;
  if (numbered !== null && !isCodec(numbered.episodes)) return numbered;
  // "DD5.1x264" is a codec wherever the name has another number.
  const date = DATE.exec(text);
  if (date !== null) return { kind: 'date', date: `${date[1]}-${date[2]}-${date[3]}` };
  return bareNumber(name, series) ?? numbered;
}
