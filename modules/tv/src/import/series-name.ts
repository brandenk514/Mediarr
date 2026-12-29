import { foldTitle } from '@mediarr/shared';
import { baseName, parseSeriesTitle, stripExtension } from './filename.js';

/**
 * What the names of a TV file and its folders say about the series (M25, issue
 * #641). Pure logic, no I/O.
 *
 *   Kids/Ghosts (US) (2021)/Season 01/Ghosts.S01E02.mkv
 *        └ title folder ──┘ └ season ┘ └ title of the file
 */

/** One reading of a name: a title with the year and the country that tell remakes apart. */
export interface SeriesClaim {
  title: string;
  year: number | null;
  /** ISO 3166-1, as the provider reports origin countries. */
  country: string | null;
}

export interface SeriesName {
  /**
   * The readings, the most literal first. "Space 1999" is a title of its own,
   * and only when nothing has it, "Space" from 1999. In parentheses there is no
   * doubt, so "Archer (2009)" has one reading.
   */
  claims: SeriesClaim[];
  year: number | null;
  /** The whole name, for a series that has to be named after it. */
  written: string;
}

export interface TvFilePlace {
  /** The folder of the series, relative to the root folder; null when there is none. */
  folder: string | null;
  /** The name of that folder. */
  folderName: string | null;
  /** The season that a folder names. */
  season: number | null;
  /** Whether a season folder lies between the series folder and the file. */
  inSeasonFolder: boolean;
  /** Whether the file is in a folder of one disc, where numbers count the disc's files. */
  onDisc: boolean;
}

const COUNTRIES: ReadonlyMap<string, string> = new Map([
  ['US', 'US'],
  ['USA', 'US'],
  ['UK', 'GB'],
  ['GB', 'GB'],
  ['AU', 'AU'],
  ['NZ', 'NZ'],
  ['CA', 'CA'],
]);

const ID_TAGS = /[{[](?:tmdb|tvdb|imdb)(?:id)?[-=][^{}[\]]*[}\]]/gi;
const BRACKETS = /\[[^[\]]*\]/g;
const EXPLICIT_YEAR = /\(((?:19|20)\d{2})\)/;
const TRAILING_YEAR = /[\s-]((?:19|20)\d{2})$/;
const TRAILING_COUNTRY = /\s(US|UK|AU|NZ|CA)$/;
const EXPLICIT_COUNTRY = /\s*\(([A-Z]{2,3})\)$/;

const SEASON_WORD = '(?:season|series|staffel|saison|temporada|stagione|seizoen|sæson|säsong|sesong)';
/** A folder that is a season and nothing else; what follows the number is the season's own title. */
const SEASON_FOLDER = new RegExp(`^(?:${SEASON_WORD}\\s?|s)(\\d{1,4})(?![\\da-z])`, 'i');
/** "Show S01 1080p", "Show Season 1", "Show.S01E02.1080p". */
const SEASON_IN_NAME = new RegExp(
  `[\\s([-](?:${SEASON_WORD}\\s?(\\d{1,2})|s(\\d{1,3})(?:e\\d{1,4})?)(?![\\da-z])`,
  'i',
);
/** "2. Staffel", "1st Season". */
const ORDINAL_SEASON_FOLDER = /^(\d{1,2})(?:st|nd|rd|th|\.)?\s?(?:season|staffel)$/i;
const SPECIALS_FOLDER = /^specials?$/i;
// eslint-disable-next-line security/detect-unsafe-regex -- anchored, and nothing in it repeats
const SEASON_RANGE = /^\s?-\s?(?:s|season\s?)?\d/i;
const DISC_FOLDER = /^(?:video.ts|bdmv|stream|(?:disc|disk|dvd|cd)\s?\d{1,2})$/i;
/** Where a release name stops being a title. */
const RELEASE_TOKEN =
  /[\s([-](?:(?:19|20)\d{2}[\s.-](?:0[1-9]|1[0-2])[\s.-](?:0[1-9]|[12]\d|3[01])|(?:2160|1080|720|576|480)[pi]|complete\s(?:series|season|collection)|complete$)(?![\da-z])/i;

/** A name without spaces uses dots and underscores for them; in others they belong to the title. */
function spaced(name: string): string {
  const text = /\s/.test(name) ? name.replaceAll('_', ' ') : name.replaceAll(/[._+]/g, ' ');
  return text.replaceAll(/\s+/g, ' ').trim();
}

function trimSeparators(text: string): string {
  return text.replace(/^[\s_-]+/, '').replace(/[\s_([-]+$/, '');
}

/** The form that titles are compared in: "S.H.I.E.L.D." is "SHIELD", and "&" is "and". */
export function compactTitle(title: string): string {
  return foldTitle(title.replaceAll('&', ' and ')).replaceAll(' ', '');
}

/** Reads a title with its year and country, as a folder or a tracked series has it. */
export function parseSeriesName(text: string): SeriesName | null {
  let written = trimSeparators(text);
  const explicit = EXPLICIT_YEAR.exec(written);
  let year: number | null = null;
  let title = written;
  if (explicit !== null && explicit.index > 0) {
    year = Number(explicit[1]);
    const rest = written.slice(explicit.index + explicit[0].length).trim();
    const country = /^\(?([A-Z]{2,3})\)?$/.exec(rest)?.[1];
    title = written.slice(0, explicit.index).trim();
    if (country !== undefined && COUNTRIES.has(country)) {
      title += ` (${country})`;
    } else {
      written = written.slice(0, explicit.index + explicit[0].length);
    }
  }
  let country: string | null = null;
  const claims: SeriesClaim[] = [];
  const keep = (): void => {
    const cleaned = trimSeparators(title);
    if (compactTitle(cleaned) !== '') claims.push({ title: cleaned, year, country });
  };
  for (;;) {
    const inParentheses: RegExpExecArray | null = country === null ? EXPLICIT_COUNTRY.exec(title) : null;
    const known = COUNTRIES.get(inParentheses?.[1] ?? '');
    if (inParentheses !== null && known !== undefined && inParentheses.index > 0) {
      country = known;
      title = title.slice(0, inParentheses.index);
      continue;
    }
    // Without parentheses they may be part of the title, so that comes first.
    const bareYear: RegExpExecArray | null = year === null ? TRAILING_YEAR.exec(title) : null;
    if (bareYear !== null && bareYear.index > 0) {
      keep();
      year = Number(bareYear[1]);
      title = trimSeparators(title.slice(0, bareYear.index));
      continue;
    }
    const bareCountry: RegExpExecArray | null = country === null ? TRAILING_COUNTRY.exec(title) : null;
    if (bareCountry !== null && bareCountry.index > 0) {
      keep();
      country = COUNTRIES.get(bareCountry[1] ?? '') ?? null;
      title = trimSeparators(title.slice(0, bareCountry.index));
      continue;
    }
    break;
  }
  keep();
  return claims.length === 0 ? null : { claims, year, written };
}

/** What one folder says: a season, a title, or both ("Show.S01.1080p.WEB-DL"). */
function readFolder(name: string): { season: number | null; title: string | null } {
  const tagless = name.replaceAll(ID_TAGS, ' ');
  const bracketless = spaced(tagless.replaceAll(BRACKETS, ' '));
  const text = bracketless === '' ? spaced(tagless) : bracketless;
  if (SPECIALS_FOLDER.test(text)) return { season: 0, title: null };
  const only = SEASON_FOLDER.exec(text) ?? ORDINAL_SEASON_FOLDER.exec(text);
  if (only !== null) {
    const isRange = SEASON_RANGE.test(text.slice(only[0].length));
    return { season: isRange ? null : Number(only[1]), title: null };
  }
  let title = text;
  let season: number | null = null;
  const token = SEASON_IN_NAME.exec(title);
  if (token !== null && token.index > 0) {
    // "S01-S05" is every season, so it names none.
    if (!SEASON_RANGE.test(title.slice(token.index + token[0].length))) {
      season = Number(token[1] ?? token[2]);
    }
    title = title.slice(0, token.index);
  }
  const release = RELEASE_TOKEN.exec(title);
  if (release !== null && release.index > 0) title = title.slice(0, release.index);
  return { season, title: trimSeparators(title) };
}

/** Finds the folder of the series: the innermost one that is not only a season or a disc. */
export function placeOf(path: string): TvFilePlace {
  const folders = path.split('/').slice(0, -1);
  let last = folders.length - 1;
  while (last > 0 && DISC_FOLDER.test(spaced(folders.at(last) ?? ''))) last -= 1;
  const onDisc = last < folders.length - 1;
  const innermost = last;
  let season: number | null = null;
  for (; last >= 0; last -= 1) {
    const read = readFolder(folders.at(last) ?? '');
    season ??= read.season;
    if (read.title === null) continue;
    // "Show/Show.S01.1080p": one more level for the same series.
    const parent = read.season === null || last === 0 ? null : readFolder(folders.at(last - 1) ?? '');
    if (parent?.title != null && sharesTitle(parseSeriesName(read.title), parseSeriesName(parent.title))) {
      continue;
    }
    break;
  }
  return {
    folder: last < 0 ? null : folders.slice(0, last + 1).join('/'),
    folderName: last < 0 ? null : (folders.at(last) ?? null),
    season,
    inSeasonFolder: last >= 0 && last < innermost,
    onDisc,
  };
}

/** The series that a folder's name claims. */
export function folderSeriesName(name: string): SeriesName | null {
  const { title } = readFolder(name);
  return title === null ? null : parseSeriesName(title);
}

/** "S01E05v2" and "1x05v2": a corrected release of the same episode. */
const VERSION_SUFFIX = /((?:s\d{1,3}[\s._-]?e|\de|\dx|-e)\d{1,4})v\d(?![\da-z])/gi;
/** "1x05x06": two or more episodes of one season. */
// eslint-disable-next-line security/detect-unsafe-regex -- every repeat starts with an x, so there is one way to read a name
const SHORTHAND_CHAIN = /(?<![\da-z])(\d{1,2})x(\d{2,3}(?:x\d{2,3})+)(?![\da-z])/gi;

/**
 * The file's name without tags for ids and release groups, extension included,
 * and with its numbering in a form that the parsers know.
 */
export function plainFileName(path: string): string {
  return baseName(path)
    .replaceAll(ID_TAGS, ' ')
    .replace(/^\s*\[[^[\]]*\]/, '')
    .replaceAll(VERSION_SUFFIX, '$1')
    .replaceAll(SHORTHAND_CHAIN, (_, season: string, episodes: string) =>
      episodes
        .split(/x/i)
        .map((episode) => `${season}x${episode}`)
        .join(' '),
    )
    .trim();
}

const EPISODE_TOKEN =
  /(?:^|[\s-])(?:(?:[eé]pisode|episodio|folge|aflevering|avsnitt|ep|e)\s?\d{1,4}|(?:19|20)\d{2}[\s-](?:0[1-9]|1[0-2])[\s-](?:0[1-9]|[12]\d|3[01]))(?![\da-z])/i;
const DASHED_NUMBER = /\s-\s\d{1,4}(?:v\d)?(?=\s|$)/i;

/** The series that a file's own name claims: what stands in front of its number. */
export function fileSeriesName(path: string): SeriesName | null {
  const name = plainFileName(path);
  const numbered = parseSeriesTitle(name);
  const text = numbered ?? spaced(stripExtension(name));
  // Also behind a title that was cut at "DD5.1x264", which is no number.
  const token = EPISODE_TOKEN.exec(text) ?? DASHED_NUMBER.exec(text);
  if (numbered === null && token === null) return null;
  const title = text.slice(0, token?.index);
  // "Frieren S2 - 05"
  const season = SEASON_IN_NAME.exec(title);
  return parseSeriesName(title.slice(0, season?.index));
}

/** Whether two names have a reading with the same title. */
export function sharesTitle(a: SeriesName | null, b: SeriesName | null): boolean {
  if (a === null || b === null) return false;
  const titles = new Set(a.claims.map(({ title }) => compactTitle(title)));
  return b.claims.some(({ title }) => titles.has(compactTitle(title)));
}
