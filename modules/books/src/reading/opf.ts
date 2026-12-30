/**
 * The OPF package document (M25, issue #643): the metadata container an
 * EPUB carries in its zip — META-INF/container.xml points at it — and the
 * sidecar Calibre and conversion tools write beside a book file
 * (metadata.opf, <stem>.opf). Identification reads the list #643 scopes:
 * title, creators, ISBN, language, series, publisher and publication
 * year. The first occurrence of each wins, the NFO scan's rule (#640).
 *
 * The parse is a textual scan in the posture of the NFO scan (#640): no
 * DTD machinery at all, so no external entity is ever resolved; only the
 * five XML entities decode and every other entity reference stays as
 * written. The reader caps the file size before reading it, and the scan
 * passes over the text once, whatever is in it. Malformed markup never
 * throws: whatever well-formed tags are found are reported, the rest is
 * ignored — an EPUB without details is a file that says nothing, not a
 * failure.
 *
 * Language, series and publisher have no column in the library (#44 left
 * series metadata out of v1), so those facts are read into the result and
 * not persisted; the year breaks title ties and the ISBN identifies the
 * edition (#643's matching).
 */

import { normalizeIsbn } from '../import/engine.js';

/** What an OPF says about a book; null or empty where it says nothing. */
export interface BookOpfFacts {
  title: string | null;
  /**
   * Creators in document order — `dc:creator` with the role "aut" or no
   * role at all. A translator, illustrator or editor (`opf:role="trl"`
   * and kin) is a contributor, not the author, and is left out.
   */
  authors: string[];
  isbn10: string | null;
  isbn13: string | null;
  /** `dc:language` — read, not persisted (#44: the library has no slot). */
  language: string | null;
  /** `calibre:series` — read, not persisted (#44). */
  series: string | null;
  /** `dc:publisher` — read, not persisted (#44). */
  publisher: string | null;
  /** The first four-digit year in `dc:date`, 18xx–20xx; null otherwise. */
  year: number | null;
}

// The NFO scan's element reader (#640), duplicated on purpose: the modules
// are self-contained workspaces, and the scan is the one rule both follow.
const TAG_PATTERN = /<(\/?)(dc:title|dc:creator|dc:identifier|dc:language|dc:publisher|dc:date|meta)\b([^<>]*)>/gi;
const CDATA_OPEN = '<![CDATA[';
const CDATA_CLOSE = ']]>';

/**
 * Decodes the five XML entities, &amp; last: "&amp;lt;" is the literal
 * text "&lt;", not "<". Everything else stays as written — the scan never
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
 * One pass from tag to tag: a pattern that looks for each closing tag
 * anew takes minutes on a large file full of tags that are never closed
 * (the NFO scan's lesson, #640).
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

/**
 * An element's attributes as a map. A Map, not an object: the keys come
 * out of untrusted markup, and a `__proto__` attribute must not land
 * anywhere.
 */
function attributesOf(attributes: string): Map<string, string> {
  const out = new Map<string, string>();
  // The name length is capped (#643): an unbounded `[\w:.-]+` backtracks
  // quadratically on a run of attribute characters that never forms a
  // `key="value"` pair — the length-cap posture pdf.ts's XMP scan takes.
  for (const match of attributes.matchAll(/([\w:.-]{1,256})\s*=\s*["']([^"']*)["']/g)) {
    const key = (match[1] ?? '').toLowerCase();
    if (!out.has(key)) {
      out.set(key, match[2] ?? '');
    }
  }
  return out;
}

/**
 * Reads what an OPF body says about the book. Never throws: a body
 * without the package tags answers all-null, and the caller treats that
 * as "no details".
 */
export function parseOpf(text: string): BookOpfFacts {
  let title: string | null = null;
  let isbn10: string | null = null;
  let isbn13: string | null = null;
  let language: string | null = null;
  let series: string | null = null;
  let publisher: string | null = null;
  let year: number | null = null;
  const authors: string[] = [];

  for (const element of readElements(text)) {
    const attributes = attributesOf(element.attributes);
    switch (element.name) {
      case 'dc:title':
        if (title === null && element.text !== '') {
          title = element.text;
        }
        break;
      case 'dc:creator': {
        const role = (attributes.get('opf:role') ?? '').toLowerCase();
        // A role other than "aut" names a contributor, not the author; no
        // role at all is an author — the EPUB default.
        if ((role === '' || role === 'aut') && element.text !== '') {
          authors.push(element.text);
        }
        break;
      }
      case 'dc:identifier': {
        // The engine's normalization (#175): hyphens and whitespace out,
        // the 10/13-digit shapes in. Every identifier's text rides through
        // it — a UUID or a URI never matches the shapes, and the bare
        // ISBN some converters write does.
        const isbn = normalizeIsbn(element.text);
        isbn10 ??= isbn.isbn10;
        isbn13 ??= isbn.isbn13;
        break;
      }
      case 'dc:language':
        if (language === null && element.text !== '') {
          language = element.text;
        }
        break;
      case 'dc:publisher':
        if (publisher === null && element.text !== '') {
          publisher = element.text;
        }
        break;
      case 'dc:date': {
        if (year === null) {
          // "2011-09-27" and "2011" both carry 2011; a longer digit run
          // carries nothing (the year rules' 18/19/20 prefix).
          const found = /(?:^|\D)((?:18|19|20)\d{2})(?!\d)/.exec(element.text);
          if (found !== null) {
            year = Number(found[1]);
          }
        }
        break;
      }
      case 'meta': {
        const key = (attributes.get('name') ?? attributes.get('property') ?? '').toLowerCase();
        if (key === 'calibre:isbn' && (isbn10 === null || isbn13 === null)) {
          const isbn = normalizeIsbn(element.text);
          isbn10 ??= isbn.isbn10;
          isbn13 ??= isbn.isbn13;
        } else if (key === 'calibre:series' && series === null && element.text !== '') {
          series = element.text;
        }
        break;
      }
    }
  }

  return { title, authors, isbn10, isbn13, language, series, publisher, year };
}

/**
 * Whether the facts carry anything identification can use — an OPF that
 * parsed but says nothing matchable is no facts (#640's rule, narrowed to
 * what #643 matches on: language, series and publisher alone do not
 * identify a book, so a sidecar carrying only those falls through to the
 * next candidate).
 */
export function hasOpfFacts(facts: BookOpfFacts): boolean {
  return (
    facts.title !== null ||
    facts.authors.length > 0 ||
    facts.isbn10 !== null ||
    facts.isbn13 !== null ||
    facts.year !== null
  );
}

/**
 * The zip's META-INF/container.xml: its `rootfile` full-path attribute
 * points at the OPF. The first rootfile wins; a container without one is
 * damaged — an EPUB with no package document cannot be read (#643).
 */
export function parseContainerXml(text: string): string | null {
  const match = /<rootfile\b[^>]*?\bfull-path\s*=\s*["']([^"']+)["']/i.exec(text);
  const path = match?.[1]?.trim();
  return path === undefined || path === '' ? null : path;
}