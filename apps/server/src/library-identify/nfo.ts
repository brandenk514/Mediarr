/**
 * The sidecar tag file beside a media file (M25, issue #640 — shared with
 * #641 to #643): the KODI, Emby and Jellyfin NFO. Identification reads it
 * for <title>, <year>, <uniqueid type="tmdb"> and <uniqueid type="imdb">,
 * and for the older, simpler tags Jellyfin and Emby write (#687 review):
 * <tmdbid>603</tmdbid> and <imdbid>tt0133093</imdbid> — the uniqueid form
 * outranks them, and a legacy tag fills what the uniqueid scan left empty.
 * The first occurrence of each wins. The IMDb rule is the one the TMDB
 * client enforces (#687 review) — one pattern the names and the NFO read
 * with and the client sends with.
 *
 * The parse is a textual scan, so no external entity is ever resolved — the
 * parser has no DTD machinery at all, and only the five XML entities
 * decode; every other entity reference stays as written. The reader caps
 * the file size before reading it (MAX_NFO_BYTES is that contract), and the
 * scan passes over the text once, whatever is in it. Malformed markup never throws: whatever well-
 * formed tags are found are reported, the rest is ignored.
 */

import { IMDb_ID_PATTERN } from '@mediarr/module-movies';
import { TVDB_ID_PATTERN } from './names.js';

/** The reader's size cap. Kodi lists the whole cast and every picture: 100 KB is not rare. */
export const MAX_NFO_BYTES = 1024 * 1024;

/** What the NFO says about the file; null where it says nothing. */
export interface NfoFacts {
  tmdbId: number | null;
  imdbId: string | null;
  title: string | null;
  year: number | null;
}

/** The year range the name rules use (#144) — an NFO year outside it is unknown. */
const YEAR_PATTERN = /^(?:18|19|20)\d{2}$/;

// `tmdbid` and `imdbid` are the older, simpler tags Jellyfin and Emby write
// (#687 review): the uniqueid form outranks them, and they fill what it left
// empty.
const TAG_PATTERN = /<(\/?)(title|year|premiered|uniqueid|tmdbid|imdbid|tvdbid)\b([^<>]*)>/gi;
const TYPE_ATTRIBUTE = /\btype\s*=\s*["']([^"']+)["']/i;
const CDATA_OPEN = '<![CDATA[';
const CDATA_CLOSE = ']]>';

/**
 * Decodes the five XML entities, &amp; last: "&amp;lt;" is the literal text
 * "&lt;", not "<". Everything else stays as written — the scan never
 * reaches out for a DTD, so an external entity cannot be resolved.
 */
function decodeEntities(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function stripCdata(text: string): string {
  return text.replaceAll(CDATA_OPEN, '').replaceAll(CDATA_CLOSE, '');
}

function plainText(raw: string): string {
  return decodeEntities(stripCdata(raw)).trim();
}

interface Element {
  name: string;
  attributes: string;
  text: string;
}

interface OpenTag {
  name: string;
  attributes: string;
  start: number;
}

/**
 * The elements the facts are read from. One pass from tag to tag: a pattern
 * that looks for each closing tag anew takes minutes on a large file full of
 * tags that are never closed.
 */
function readElements(text: string): Element[] {
  const elements: Element[] = [];
  let open = null as OpenTag | null;
  for (const match of text.matchAll(TAG_PATTERN)) {
    const name = (match[2] ?? '').toLowerCase();
    const attributes = match[3] ?? '';
    if (match[1] === '/') {
      if (open?.name === name) {
        elements.push({
          name,
          attributes: open.attributes,
          text: plainText(text.slice(open.start, match.index)),
        });
        open = null;
      }
    } else if (open?.name !== name && !attributes.endsWith('/')) {
      open = { name, attributes, start: match.index + match[0].length };
    }
  }
  return elements;
}

/** Whether the facts carry anything — an empty tag file says nothing (#640). */
export function hasNfoFacts(facts: NfoFacts): boolean {
  return (
    facts.tmdbId !== null || facts.imdbId !== null || facts.title !== null || facts.year !== null
  );
}

/**
 * Reads what an NFO body says about the file. Never throws: a body without
 * the tags answers all-null, and the caller treats that as "no NFO".
 */
export function parseNfo(text: string): NfoFacts {
  let tmdbId: number | null = null;
  let imdbId: string | null = null;
  const elements = readElements(text);
  const textOf = (name: string): string =>
    elements.find((element) => element.name === name)?.text ?? '';
  for (const { name, attributes, text: value } of elements) {
    if (name !== 'uniqueid') continue;
    const type = TYPE_ATTRIBUTE.exec(attributes)?.[1]?.toLowerCase();
    if (type === 'tmdb' && tmdbId === null && /^\d+$/.test(value)) {
      const parsed = Number(value);
      if (parsed > 0 && parsed <= 2_147_483_647) {
        tmdbId = parsed;
      }
    } else if (type === 'imdb' && imdbId === null && IMDb_ID_PATTERN.test(value)) {
      imdbId = value;
    }
  }
  // The legacy tags fill what the uniqueid scan left empty (#687 review):
  // the same value rules — the client's IMDb shape, the table's id range.
  if (tmdbId === null) {
    const value = textOf('tmdbid');
    if (/^\d+$/.test(value)) {
      const parsed = Number(value);
      if (parsed > 0 && parsed <= 2_147_483_647) {
        tmdbId = parsed;
      }
    }
  }
  if (imdbId === null) {
    const value = textOf('imdbid');
    if (IMDb_ID_PATTERN.test(value)) {
      imdbId = value;
    }
  }

  const title = textOf('title');
  const yearText = textOf('year');
  return {
    tmdbId,
    imdbId,
    title: title === '' ? null : title,
    year: YEAR_PATTERN.test(yearText) ? Number(yearText) : null,
  };
}

/** Reads a series' `tvshow.nfo` (#641). Kodi writes `premiered` where it used to write `year`. */
export function parseSeriesNfo(text: string): NfoFacts & { tvdbId: string | null } {
  const facts = parseNfo(text);
  const elements = readElements(text);
  const premiered = elements.find(({ name }) => name === 'premiered')?.text.slice(0, 4) ?? '';
  const tvdbIds = [
    ...elements.filter(
      ({ name, attributes }) =>
        name === 'uniqueid' && TYPE_ATTRIBUTE.exec(attributes)?.[1]?.toLowerCase() === 'tvdb',
    ),
    ...elements.filter(({ name }) => name === 'tvdbid'),
  ];
  return {
    ...facts,
    year: facts.year ?? (YEAR_PATTERN.test(premiered) ? Number(premiered) : null),
    tvdbId: tvdbIds.find((element) => TVDB_ID_PATTERN.test(element.text))?.text ?? null,
  };
}
