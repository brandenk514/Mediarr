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
 * the file size before reading it (MAX_NFO_BYTES is that contract); larger
 * files are not tag files. Malformed markup never throws: whatever well-
 * formed tags are found are reported, the rest is ignored.
 */

import { IMDb_ID_PATTERN } from '@mediarr/module-movies';

/** The reader's size cap: NFO files are small; anything larger is not one. */
export const MAX_NFO_BYTES = 64 * 1024;

/** What the NFO says about the file; null where it says nothing. */
export interface NfoFacts {
  tmdbId: number | null;
  imdbId: string | null;
  title: string | null;
  year: number | null;
}

/** The year range the name rules use (#144) — an NFO year outside it is unknown. */
const YEAR_PATTERN = /^(?:18|19|20)\d{2}$/;

const TITLE_PATTERN = /<title\b[^>]*>([\s\S]*?)<\/title>/i;
const YEAR_PATTERN_TAG = /<year\b[^>]*>([\s\S]*?)<\/year>/i;
const UNIQUEID_PATTERN = /<uniqueid\b([^>]*)>([\s\S]*?)<\/uniqueid>/gi;
const TYPE_ATTRIBUTE = /\btype\s*=\s*["']([^"']+)["']/i;
// The older, simpler tags Jellyfin and Emby write (#687 review): the
// uniqueid form outranks them, and they fill what it left empty.
const TMDBID_TAG_PATTERN = /<tmdbid\b[^>]*>([\s\S]*?)<\/tmdbid>/i;
const IMDbID_TAG_PATTERN = /<imdbid\b[^>]*>([\s\S]*?)<\/imdbid>/i;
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
  UNIQUEID_PATTERN.lastIndex = 0;
  for (;;) {
    const match = UNIQUEID_PATTERN.exec(text);
    if (match === null) break;
    const type = TYPE_ATTRIBUTE.exec(match[1] ?? '')?.[1]?.toLowerCase();
    const value = plainText(match[2] ?? '');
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
    const value = plainText(TMDBID_TAG_PATTERN.exec(text)?.[1] ?? '');
    if (/^\d+$/.test(value)) {
      const parsed = Number(value);
      if (parsed > 0 && parsed <= 2_147_483_647) {
        tmdbId = parsed;
      }
    }
  }
  if (imdbId === null) {
    const value = plainText(IMDbID_TAG_PATTERN.exec(text)?.[1] ?? '');
    if (IMDb_ID_PATTERN.test(value)) {
      imdbId = value;
    }
  }

  const title = plainText(TITLE_PATTERN.exec(text)?.[1] ?? '');
  const yearText = plainText(YEAR_PATTERN_TAG.exec(text)?.[1] ?? '');
  return {
    tmdbId,
    imdbId,
    title: title === '' ? null : title,
    year: YEAR_PATTERN.test(yearText) ? Number(yearText) : null,
  };
}