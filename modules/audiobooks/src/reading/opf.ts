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
 * The tags are found by their positions — `indexOf('<')` and
 * `indexOf('>')`, the way this pull request's OverDrive reader scans its
 * markers — and not by a pattern: a pattern that walks a tag went
 * quadratic on a file of `<A` and dashes, and a sidecar may be 1 MiB
 * (#405 review's CodeQL finding).
 *
 * Element and attribute names match whatever prefix the document declares
 * (`dc:title`, `opf:role`, a default namespace) by their local name — the
 * way audiobookshelf reads them through a full XML parse, without one.
 */

import type { AudiobookMetadata } from './metadata.js';
import { dedupeNames, emptyAudiobookMetadata } from './metadata.js';
import { parsePreciseDate } from '@mediarr/shared';

/** One tag of the document, found by its positions alone. */
interface ScannedTag {
  /** Position of the `<` that opens the tag. */
  start: number;
  /** Position just past the `>` that closes it. */
  end: number;
  /** The tag's local name, lowercased — `dc:title` matches `title`. */
  name: string;
  /** Whether the tag closes an element (`</`). */
  closing: boolean;
  /** Whether the tag was self-closing (`/>`), so its text is empty. */
  selfClosed: boolean;
  /** The text between the name and the `/`, if any — the attributes. */
  attributes: string;
}

/**
 * The tags of the text, in order, found by position and not by pattern:
 * a tag runs from a `<` to the next `>`, and a span that carries another
 * `<` before that `>` is not a tag — the scan steps past that `<` and
 * reads the one behind it. The position arrays are built once and walked
 * forward, so the whole scan is one pass whatever the file holds: the
 * pattern this replaced went quadratic on a file of `<A` and dashes, and
 * a sidecar may be 1 MiB (#405 review's CodeQL finding). This is the
 * OverDrive reader's posture — `indexOf` over the markers, no
 * backtracking — applied to the whole document.
 */
function scanTags(text: string): ScannedTag[] {
  const tags: ScannedTag[] = [];
  // Every `<` and every `>`, in order: two monotonic walks that together
  // cross the file once.
  const opens: number[] = [];
  for (let at = text.indexOf('<'); at !== -1; at = text.indexOf('<', at + 1)) opens.push(at);
  const closes: number[] = [];
  for (let at = text.indexOf('>'); at !== -1; at = text.indexOf('>', at + 1)) closes.push(at);
  // The first `>` at or behind each `<` never moves back, so one pointer
  // over the closes serves every open.
  let ci = 0;
  for (let oi = 0; oi < opens.length; oi += 1) {
    const at = opens.at(oi) ?? 0;
    while (ci < closes.length && (closes.at(ci) ?? 0) < at) ci += 1;
    const close = ci < closes.length ? (closes.at(ci) ?? -1) : -1;
    // A `<` of the next open inside this span makes it no tag: the scan
    // steps past it and reads the tag behind, the way the pattern did.
    const nextOpen = oi + 1 < opens.length ? (opens.at(oi + 1) ?? -1) : -1;
    if (close === -1 || (nextOpen !== -1 && nextOpen < close)) continue;
    const tag = readTagShape(text, at, close);
    if (tag !== null) tags.push(tag);
  }
  return tags;
}

/**
 * The shape of one tag, parsed character by character from its `<` to its
 * `>`: an optional `/`, a name that starts with a letter or underscore and
 * carries word characters, dots, colons and dashes — the namespace prefix
 * included, because the metadata matches names by their local part — then
 * the attributes up to the `>`, and a `/` just before it makes the tag
 * self-closing. Null when the span is not a tag at all (`<!`, `<?`, a
 * bare `<`), the way the pattern it replaced skipped them.
 */
function readTagShape(text: string, at: number, close: number): ScannedTag | null {
  let i = at + 1;
  const closing = text.at(i) === '/';
  if (closing) i += 1;
  const nameStart = i;
  const first = text.at(i) ?? '';
  if (first === '' || !/[A-Za-z_]/.test(first)) return null;
  i += 1;
  while (i < close && /[\w.:-]/.test(text.at(i) ?? '')) i += 1;
  const rest = text.slice(i, close);
  const selfClosed = rest.endsWith('/');
  return {
    start: at,
    end: close + 1,
    name: localName(text.slice(nameStart, i)),
    closing,
    selfClosed,
    attributes: selfClosed ? rest.slice(0, -1) : rest,
  };
}

/**
 * One attribute of a tag: its name and its quoted value. The scan finds
 * every attribute in one linear pass, and the prefix — `opf:role` — is
 * not part of the name, the way the metadata reads them behind whatever
 * namespace the document declares. The value decodes its entities:
 * calibre stores `Cal &amp; Series` (#405 review).
 */
const ATTRIBUTE = /(?:^|\s)([\w.:-]+)\s*=\s*["']([^"']*)["']/g;

/** An attribute value by its local name; null when the tag does not carry it. */
function attribute(attributes: string, name: string): string | null {
  for (const match of attributes.matchAll(ATTRIBUTE)) {
    const written = (match[1] ?? '').toLowerCase();
    const colon = written.lastIndexOf(':');
    const local = colon === -1 ? written : written.slice(colon + 1);
    if (local === name) return decodeEntities(match[2] ?? '');
  }
  return null;
}

const CDATA_OPEN = '<![CDATA[';
const CDATA_CLOSE = ']]>';

function codePoint(value: number): string {
  // Zero is no character: a NUL is the byte sequence Postgres text
  // rejects, and `&#0;` in a sidecar used to carry one to the store
  // (#405 review). The surrogate range is no character, and Postgres
  // text rejects one.
  if (!Number.isInteger(value) || value < 1 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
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
 * One pass from tag to tag over the position scan: a pattern that looks
 * for each closing tag anew takes minutes on a large file full of tags
 * that are never closed — the rule library-identify's nfo.ts set (#640).
 * An element that opens inside another replaces it, so a dirty file
 * reports the well-formed tags it holds and loses the rest, the way that
 * parser does.
 */
function readElements(text: string): Element[] {
  const elements: Element[] = [];
  let open: { name: string; attributes: string; start: number } | null = null;
  for (const tag of scanTags(text)) {
    if (tag.closing) {
      if (open !== null && open.name === tag.name) {
        elements.push({
          name: tag.name,
          attributes: open.attributes,
          text: plainText(text.slice(open.start, tag.start)),
          selfClosed: false,
        });
        open = null;
      }
      continue;
    }
    if (tag.selfClosed) {
      if (WANTED.has(tag.name)) {
        elements.push({ name: tag.name, attributes: tag.attributes, text: '', selfClosed: true });
      }
      continue;
    }
    if (WANTED.has(tag.name)) {
      // An element that opens inside another replaces it: the one that was
      // open never closes in this file, and its text would run to the end.
      if (open === null || open.name !== tag.name) {
        open = { name: tag.name, attributes: tag.attributes, start: tag.end };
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
        // Calibre stores the list with its quotes encoded as &quot;; the
        // attribute's value decodes them already (#405 review).
        const value = JSON.parse(content) as { '#value#'?: unknown };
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
 * Takes every tag off the text, by position and not by pattern: each run
 * from a `<` to the next `>` comes off, and the scan moves on past it —
 * one pass whatever the text holds, where the pattern this replaces went
 * quadratic on a description full of `<` (#405 review's CodeQL finding).
 * A `<` whose `>` never comes stays as written: it is damage, and the
 * text around it stands, the way the pattern it replaced left it.
 */
function stripTags(text: string): string {
  let result = '';
  let last = 0;
  for (;;) {
    const at = text.indexOf('<', last);
    if (at === -1) break;
    const close = text.indexOf('>', at + 1);
    if (close === -1) break;
    result += text.slice(last, at);
    last = close + 1;
  }
  return result + text.slice(last);
}

/**
 * The description on its own pass: the first `dc:description`, its text
 * with every tag off it — calibre stores the publisher's HTML — and
 * trimmed. The same position scan as the elements' read, so the pass
 * stays linear whatever the file holds: the description runs from its
 * opening tag to the closing tag that follows it.
 *
 * The text is decoded first, then the tags come off, then what is left is
 * decoded again: calibre escapes the publisher's HTML into the XML, so a
 * single decode turns `&amp;lt;b&amp;gt;` into the tag `<b>` the second
 * pass removes, and the entities that survive are the text the publisher
 * wrote (#405 review). The tags come off without leaving their place
 * behind, the way the sanitizer audiobookshelf's reader runs discards
 * them; the text between them stands as it is.
 */
function readDescription(text: string): string | null {
  let openEnd = -1;
  let inner: string | null = null;
  for (const tag of scanTags(text)) {
    if (tag.name !== 'description') continue;
    if (openEnd === -1) {
      // A self-closing description carries no text.
      if (tag.closing || tag.selfClosed) continue;
      openEnd = tag.end;
    } else if (tag.closing) {
      inner = text.slice(openEnd, tag.start);
      break;
    }
  }
  if (inner === null) return null;
  const decoded = decodeEntities(inner.replaceAll(CDATA_OPEN, '').replaceAll(CDATA_CLOSE, ''));
  const plain = decodeEntities(stripTags(decoded)).trim();
  return plain === '' ? null : plain;
}