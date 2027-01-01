/**
 * The audiobook's `.opf` sidecar (M24, issue #405) — pure logic, no I/O.
 *
 * The OPF is the EPUB package document calibre and the other tools write
 * beside the audio: its `dc:` elements carry the book's title, creators
 * with their roles, its ISBN and ASIN, its description and series. The
 * scan reads it beside the audio files, and the precedence setting decides
 * where it lands (#405).
 *
 * The parse is a textual scan — one pass from tag to tag, the sidecar
 * readers' posture (library-identify's nfo.ts) — so no DTD machinery
 * exists at all and no external entity can ever be resolved; the five XML
 * entities and the numeric character references decode, and every other
 * entity reference stays as written. The reader caps the file size before
 * reading it. Malformed markup never throws: whatever well-formed tags are
 * found are reported, the rest is ignored.
 *
 * Element and attribute names match whatever prefix the document declares
 * (`dc:title`, `opf:role`, a default namespace) by their local name — the
 * way audiobookshelf reads them through a full XML parse, without one.
 */

import type { AudiobookMetadata } from './metadata.js';
import { dedupeNames, emptyAudiobookMetadata } from './metadata.js';
import { parsePreciseDate } from '@mediarr/shared';

/**
 * Every tag, opening or closing, whatever its name: the one-pass pattern.
 * The name carries the namespace prefix — `dc:title` — because the scan
 * matches names by their local part, and the prefix decides nothing here.
 */
const TAG = /<(\/?)([A-Za-z_][\w.:-]*)([^<>]*)>/g;
/**
 * One attribute of a tag: its name and its quoted value. The scan finds
 * every attribute in one linear pass, and the prefix — `opf:role` — is
 * not part of the name, the way the metadata reads them behind whatever
 * namespace the document declares.
 */
const ATTRIBUTE = /(?:^|\s)([\w.:-]+)\s*=\s*["']([^"']*)["']/g;

/** An attribute value by its local name; null when the tag does not carry it. */
function attribute(attributes: string, name: string): string | null {
  for (const match of attributes.matchAll(ATTRIBUTE)) {
    const written = (match[1] ?? '').toLowerCase();
    const colon = written.lastIndexOf(':');
    const local = colon === -1 ? written : written.slice(colon + 1);
    if (local === name) return match[2] ?? '';
  }
  return null;
}

const CDATA_OPEN = '<![CDATA[';
const CDATA_CLOSE = ']]>';

function codePoint(value: number): string {
  // The surrogate range is no character, and Postgres text rejects one.
  if (!Number.isInteger(value) || value < 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
    return '';
  }
  try {
    return String.fromCodePoint(value);
  } catch {
    return '';
  }
}

/**
 * Decodes the numeric character references and the five XML entities,
 * &amp; last: "&amp;lt;" is the literal "&lt;" text, never "<". Every other
 * entity reference stays as written — the scan never reaches out for a DTD,
 * so an external entity cannot be resolved.
 */
function decodeEntities(text: string): string {
  return text
    .replaceAll(/&#x([0-9a-fA-F]{1,6});/g, (_all, hex: string) => codePoint(parseInt(hex, 16)))
    .replaceAll(/&#(\d{1,7});/g, (_all, decimal: string) => codePoint(Number(decimal)))
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function plainText(raw: string): string {
  return decodeEntities(raw.replaceAll(CDATA_OPEN, '').replaceAll(CDATA_CLOSE, '')).trim();
}

/** The local name of a possibly prefixed element name. */
function localName(name: string): string {
  const colon = name.lastIndexOf(':');
  return (colon === -1 ? name : name.slice(colon + 1)).toLowerCase();
}

/** The elements the metadata is read from, by their local name. */
const WANTED = new Set([
  'title',
  'subtitle',
  'creator',
  'identifier',
  'subject',
  'language',
  'date',
  'publisher',
  'tag',
  'meta',
]);

interface Element {
  name: string;
  attributes: string;
  text: string;
  /** Whether the tag was self-closing, so its text is empty whatever follows it. */
  selfClosed: boolean;
}

/**
 * One pass from tag to tag: a pattern that looks for each closing tag anew
 * takes minutes on a large file full of tags that are never closed — the
 * rule library-identify's nfo.ts set (#640). An element that opens inside
 * another replaces it, so a dirty file reports the well-formed tags it
 * holds and loses the rest, the way that parser does.
 */
function readElements(text: string): Element[] {
  const elements: Element[] = [];
  let open: { name: string; attributes: string; start: number } | null = null;
  for (const match of text.matchAll(TAG)) {
    const closing = match[1] === '/';
    const name = localName(match[2] ?? '');
    const attributes = match[3] ?? '';
    const selfClosed = (match[0] ?? '').endsWith('/>');
    if (closing) {
      if (open !== null && open.name === name) {
        elements.push({
          name,
          attributes: open.attributes,
          text: plainText(text.slice(open.start, match.index ?? 0)),
          selfClosed: false,
        });
        open = null;
      }
      continue;
    }
    if (selfClosed) {
      if (WANTED.has(name)) {
        elements.push({ name, attributes, text: '', selfClosed: true });
      }
      continue;
    }
    if (WANTED.has(name)) {
      // An element that opens inside another replaces it: the one that was
      // open never closes in this file, and its text would run to the end.
      if (open === null || open.name !== name) {
        open = { name, attributes, start: (match.index ?? 0) + match[0].length };
      }
    }
  }
  return elements;
}

/** The text elements, first occurrence each — a repeated tag says nothing new. */
function firstText(elements: Element[], name: string): string | null {
  const found = elements.find((element) => element.name === name && !element.selfClosed);
  return found === undefined ? null : found.text === '' ? null : found.text;
}

interface Creator {
  value: string;
  role: string | null;
}

/**
 * The creators with their roles: the `role` attribute first (the EPUB 2
 * and calibre form), and the EPUB 3 `meta refines` behind it — a refine
 * for a creator's id outranks the attribute, the way audiobookshelf reads
 * them (#405).
 */
function creatorsOf(elements: Element[]): Creator[] {
  const refines = new Map<string, Map<string, string>>();
  for (const element of elements) {
    if (element.name !== 'meta' || element.selfClosed) continue;
    const refinesId = attribute(element.attributes, 'refines');
    const property = attribute(element.attributes, 'property');
    if (refinesId === null || property === null || refinesId === '' || property === '') continue;
    let byProperty = refines.get(refinesId);
    if (byProperty === undefined) {
      byProperty = new Map();
      refines.set(refinesId, byProperty);
    }
    byProperty.set(property, element.text);
  }
  const creators: Creator[] = [];
  for (const element of elements) {
    if (element.name !== 'creator' || element.text === '') continue;
    const id = attribute(element.attributes, 'id');
    const refined = id === null ? undefined : refines.get(`#${id}`);
    creators.push({
      value: element.text,
      role: refined?.get('role') ?? attribute(element.attributes, 'role'),
    });
  }
  return creators;
}

function withRole(creators: Creator[], role: string): string[] {
  return dedupeNames(creators.filter((creator) => creator.role === role).map((creator) => creator.value));
}

/** The identifiers by their scheme: `opf:scheme="ISBN"` and the plain form alike. */
function identifierOf(elements: Element[], scheme: string): string | null {
  for (const element of elements) {
    if (element.name !== 'identifier' || element.text === '') continue;
    const value = attribute(element.attributes, 'scheme');
    if (value !== null && value.toUpperCase() === scheme) return element.text;
  }
  return null;
}

/**
 * The calibre series and its index: `calibre:series` behind the next
 * `calibre:series_index`, or — when the single series found carries no
 * index — any index in the file (#405, audiobookshelf's `fetchSeries`).
 * Duplicates drop, the first spelling keeping its place.
 */
function seriesOf(elements: Element[]): { name: string; sequence: string | null } | null {
  const metas = elements
    .filter((element) => element.name === 'meta' && attribute(element.attributes, 'name') !== null)
    .map((element) => ({
      name: attribute(element.attributes, 'name') ?? '',
      content: (attribute(element.attributes, 'content') ?? '').trim(),
    }));
  const found: Array<{ name: string; sequence: string | null }> = [];
  // The index belongs to the series it stands behind: the walk carries the
  // series it last opened, and anything else in between closes it.
  let open: { name: string; sequence: string | null } | null = null;
  for (const meta of metas) {
    if (meta.name === 'calibre:series' && meta.content !== '') {
      open = { name: meta.content, sequence: null };
      found.push(open);
      continue;
    }
    if (open !== null && open.sequence === null && meta.name === 'calibre:series_index' && meta.content !== '') {
      open.sequence = meta.content;
      continue;
    }
    open = null;
  }
  // One series without an index: any index in the file is its own (#405).
  const only = found.length === 1 ? found.at(0) : undefined;
  if (only !== undefined && only.sequence === null) {
    const loose = metas.find((meta) => meta.name === 'calibre:series_index' && meta.content !== '');
    if (loose !== undefined) only.sequence = loose.content;
  }
  const seen = new Set<string>();
  for (const entry of found) {
    if (seen.has(entry.name)) continue;
    seen.add(entry.name);
    return entry;
  }
  return null;
}

/**
 * Reads what an OPF says about the book. Never throws: a file without the
 * elements answers an empty source, and the fold leaves what the earlier
 * sources said. The description is the one element whose text may hold
 * markup — calibre stores the publisher's HTML — so it is read on its own
 * pass and every tag inside it comes off; the rest are plain text.
 */
export function parseAudiobookOpf(text: string): AudiobookMetadata {
  const metadata = emptyAudiobookMetadata();
  const elements = readElements(text);

  metadata.title = firstText(elements, 'title');
  metadata.subtitle = firstText(elements, 'subtitle');
  metadata.publisher = firstText(elements, 'publisher');
  metadata.language = firstText(elements, 'language');

  const date = firstText(elements, 'date');
  const parsed = date === null ? null : parsePreciseDate(date);
  if (parsed !== null) {
    metadata.publishDate = parsed.date;
    metadata.publishPrecision = parsed.precision;
  }

  metadata.isbn = identifierOf(elements, 'ISBN');
  const asin = identifierOf(elements, 'ASIN');
  if (asin !== null) metadata.asin = asin.toUpperCase();

  // Genres and tags are the repeated elements, deduped the way a sidecar's
  // lists are (#405).
  metadata.genres = dedupeNames(
    elements.filter((element) => element.name === 'subject' && element.text !== '').map((element) => element.text),
  );
  metadata.tags = dedupeNames(
    elements.filter((element) => element.name === 'tag' && element.text !== '').map((element) => element.text),
  );

  const creators = creatorsOf(elements);
  metadata.authors = withRole(creators, 'aut');
  const narrators = withRole(creators, 'nrt');
  if (narrators.length === 0) {
    // Calibre keeps the narrators in its own metadata, as a JSON list.
    const meta = elements.find(
      (element) =>
        element.name === 'meta' && attribute(element.attributes, 'name') === 'calibre:user_metadata:#narrators',
    );
    const content = meta === undefined ? null : attribute(meta.attributes, 'content');
    if (content !== null) {
      try {
        // Calibre stores the list with its quotes encoded as &quot;.
        const value = JSON.parse(decodeEntities(content)) as { '#value#'?: unknown };
        if (Array.isArray(value['#value#'])) metadata.narrators = dedupeNames(value['#value#']);
      } catch {
        // A damaged list is no narrators; the fold leaves what it had.
      }
    }
  } else {
    metadata.narrators = narrators;
  }

  const series = seriesOf(elements);
  if (series !== null) metadata.series = series;

  const description = readDescription(text);
  if (description !== null) metadata.description = description;
  return metadata;
}

/**
 * The description on its own pass: the first `dc:description`, its text
 * with every tag off it — calibre stores the publisher's HTML — decoded
 * and trimmed. The same one-pass pattern as the elements' read, so the
 * pass stays linear whatever the file holds: the description runs from
 * its opening tag to the closing tag that follows it.
 */
function readDescription(text: string): string | null {
  let openEnd = -1;
  let inner: string | null = null;
  for (const match of text.matchAll(TAG)) {
    if (localName(match[2] ?? '') !== 'description') continue;
    if (openEnd === -1) {
      // A self-closing description carries no text.
      if (match[1] === '/' || (match[0] ?? '').endsWith('/>')) continue;
      openEnd = (match.index ?? 0) + match[0].length;
    } else if (match[1] === '/') {
      inner = text.slice(openEnd, match.index ?? 0);
      break;
    }
  }
  if (inner === null) return null;
  // The tags come off without leaving their place behind, the way the
  // sanitizer audiobookshelf's reader runs discards them; the text
  // between them stands as it is.
  const plain = decodeEntities(
    inner.replaceAll(CDATA_OPEN, '').replaceAll(CDATA_CLOSE, '').replaceAll(/<[^>]*>/g, ''),
  ).trim();
  return plain === '' ? null : plain;
}