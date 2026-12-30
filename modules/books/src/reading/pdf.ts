/**
 * The details a PDF carries (M25, issue #643): the /Info dictionary's
 * Title and Author, and the XMP packet's dc:title/dc:creator. Only when
 * they look usable — a placeholder ("Microsoft Word - final2", #643's
 * named case; "Untitled") names nothing, and in a library that matches on
 * title and author a wrong name is worse than the path's name, which is
 * what the file falls back to.
 *
 * The scan is over two bounded windows the reader reads — the file's head
 * and tail. The /Info dictionary is read only from the object the trailer
 * names (#643 review: /Title is also a bookmark's key, and a window full
 * of bookmark dictionaries must not name the title), and the XMP packet
 * lives in either window; a metadata stream inside a compressed object
 * stream is out of reach, and the file goes on with its path. The trailer
 * is sought in the tail's window first, the head's after (#707 second
 * review): a PDF saved for fast web view — linearized — carries its
 * /Info-naming trailer at the file's start. The scan is textual, in the
 * NFO posture (#640): nothing external, nothing executed, and the windows
 * are capped before they are read (MAX_PDF_SCAN_WINDOW_BYTES is that
 * contract). Every scan inside a window is one pass (#643 review): the
 * literal walk is capped and resumed past the cap, the XMP elements are
 * found by hand, and the object regions are walked once each — a window
 * full of near-miss keys is bounded work.
 */

export interface PdfDetails {
  title: string | null;
  author: string | null;
}

/** Per-window scan cap: #643 reads details, not whole documents. */
export const MAX_PDF_SCAN_WINDOW_BYTES = 512 * 1024;

/** A name longer than this is not a name (#643's usability gate). */
const MAX_NAME_LENGTH = 300;

/**
 * The placeholder names the usability gate rejects (#643): a document
 * title the authoring tool invented ("Microsoft Word - final2"), or none
 * at all ("Untitled").
 */
const PLACEHOLDER_NAME = /^(?:untitled|microsoft word\s*-)/i;

function decodeBytes(bytes: Uint8Array): string | null {
  // A UTF-16BE string carries its BOM; anything else is tried as UTF-8
  // first and falls back to latin-1 — PDFDocEncoding's ASCII range is
  // identical there, and a best-effort name the usability gate still
  // judges beats no name.
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    try {
      const text = new TextDecoder('utf-16be', { fatal: true }).decode(bytes.subarray(2));
      // The decoder keeps the BOM as a leading zero-width no-break space;
      // a name never starts with one.
      return text.startsWith(String.fromCharCode(0xfeff)) ? text.slice(1) : text;
    } catch {
      return null;
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return Buffer.from(bytes).toString('latin1');
  }
}

/**
 * How far one literal string is walked (#643 review): a string that
 * never closes within the cap is damage, and the caller resumes past the
 * cap, so a window full of opening parens is one pass and never
 * quadratic. A name is at most MAX_NAME_LENGTH characters; the cap is
 * generous over it for the escapes' doubling.
 */
const MAX_LITERAL_SCAN = 4096;

/**
 * The literal string that starts at `open` (the opening paren): a
 * balanced-paren walk, because a literal may hold parens, with the
 * escapes decoded as the PDF spec writes them — \n \r \t \b \( \) \\,
 * octal \ddd, and a backslash-newline line continuation that vanishes.
 * The walk stops at MAX_LITERAL_SCAN raw characters past the opening.
 */
function findLiteralString(text: string, open: number): string | null {
  const stop = Math.min(text.length, open + 1 + MAX_LITERAL_SCAN);
  let depth = 1;
  const parts: number[] = [];
  let i = open + 1;
  while (i < stop) {
    // eslint-disable-next-line security/detect-object-injection -- walk position in the bounded window text, never input
    const char = text[i] ?? '';
    if (char === '\\') {
      const next = text[i + 1];
      if (next === undefined) {
        break;
      }
      if (next >= '0' && next <= '7') {
        let octal = '';
        let j = i + 1;
        // eslint-disable-next-line security/detect-object-injection -- walk position in the bounded window text, never input
        while (j < stop && octal.length < 3 && (text[j] ?? '') >= '0' && (text[j] ?? '') <= '7') {
          // eslint-disable-next-line security/detect-object-injection -- walk position in the bounded window text, never input
          octal += text[j];
          j += 1;
        }
        parts.push(parseInt(octal, 8) & 0xff);
        i = j;
        continue;
      }
      switch (next) {
        case 'n':
          parts.push(0x0a);
          break;
        case 'r':
          parts.push(0x0d);
          break;
        case 't':
          parts.push(0x09);
          break;
        case 'b':
          parts.push(0x08);
          break;
        case 'f':
          parts.push(0x0c);
          break;
        case '\n':
        case '\r':
          // A line continuation: the backslash and the newline vanish.
          if (next === '\r' && text[i + 2] === '\n') {
            i += 1;
          }
          break;
        default:
          // \( \) \\ and any other escaped character stand for itself.
          parts.push(next.charCodeAt(0) & 0xff);
      }
      i += 2;
      continue;
    }
    if (char === '(') {
      depth += 1;
      parts.push(0x28);
      i += 1;
      continue;
    }
    if (char === ')') {
      depth -= 1;
      if (depth === 0) {
        return decodeBytes(Uint8Array.from(parts));
      }
      parts.push(0x29);
      i += 1;
      continue;
    }
    parts.push(char.charCodeAt(0) & 0xff);
    i += 1;
  }
  return null; // unterminated — damage, not a name
}

/**
 * The value of a `/Title` or `/Author` key in a window: the keyword is
 * found by hand (a name that only looks like one — `/Titles` — is not
 * it), then the literal or hex string that follows is decoded. The first
 * decodable value wins; the caller judges whether it is usable.
 */
function findInfoValue(text: string, keyword: string, from: number): string | null {
  let idx = from;
  for (;;) {
    const at = text.indexOf(keyword, idx);
    if (at === -1) {
      return null;
    }
    idx = at + keyword.length;
    // eslint-disable-next-line security/detect-object-injection -- walk position in the bounded window text, never input
    const after = text[idx];
    if (after !== undefined && /[A-Za-z0-9]/.test(after)) {
      idx += 1;
      continue;
    }
    let j = idx;
    // eslint-disable-next-line security/detect-object-injection -- walk position in the bounded window text, never input
    while (j < text.length && /\s/.test(text[j] ?? '')) {
      j += 1;
    }
    // eslint-disable-next-line security/detect-object-injection -- walk position in the bounded window text, never input
    if (text[j] === '(') {
      const value = findLiteralString(text, j);
      if (value !== null) {
        return value;
      }
      // Unterminated. When the walk hit the scan cap, resume past what was
      // walked, so the same damage is never walked twice (#643 review);
      // when it ran to the region's end, the region is spent either way.
      const stop = j + 1 + MAX_LITERAL_SCAN;
      idx = stop < text.length ? stop : text.length;
      continue;
    }
    // eslint-disable-next-line security/detect-object-injection -- walk position in the bounded window text, never input
    if (text[j] === '<') {
      const end = text.indexOf('>', j + 1);
      if (end === -1) {
        return null;
      }
      const hex = text.slice(j + 1, end).replaceAll(/\s+/g, '');
      if (/^[0-9a-fA-F]*$/.test(hex) && hex.length % 2 === 0) {
        const bytes = new Uint8Array(hex.length / 2);
        for (let k = 0; k < bytes.length; k += 1) {
          // eslint-disable-next-line security/detect-object-injection -- loop index over the hex string validated above, never input
          bytes[k] = parseInt(hex.slice(k * 2, k * 2 + 2), 16);
        }
        const value = decodeBytes(bytes);
        if (value !== null) {
          return value;
        }
      }
      idx = end + 1;
      continue;
    }
    // /Title with a name, a reference or nothing after it: no string to read.
    idx = j + 1;
  }
}

/**
 * The object number the last trailer naming `/Info` gives, or null
 * (#643 review): `/Title` is also the key of a bookmark's dictionary, so
 * a window full of bookmarks must not name the title — only the object a
 * trailer points at is read. The walk goes back from the window's end
 * (#713 review, point 3): the trailer that names `/Info` last is the
 * current one — an incremental update rewrites it at the end — but a
 * linearized PDF's file-end trailer names none while the one at the
 * file's start does, and a file within one scan window is the same text
 * in both. Every trailer's region is read once, backwards, each capped
 * by the trailer after it: one pass whatever the window holds. A PDF
 * that carries its cross-reference as a stream has no trailer keyword
 * and answers null — its /Info then goes unread, and the XMP packet, if
 * any, speaks.
 */
const INFO_REF = /\/Info\s+(\d{1,10})\s+0\s+R/;

function trailerInfoObject(text: string): number | null {
  let from = text.length;
  let ceiling = text.length;
  for (;;) {
    const at = text.lastIndexOf('trailer', from);
    if (at === -1) {
      return null;
    }
    // The region runs from the trailer to the cross-reference pointer — or
    // to the trailer after it. The pointer is sought inside that region
    // only: a search on to the window's end from every trailer would make a
    // window full of the keyword quadratic.
    const region = text.slice(at, ceiling);
    const startxref = region.indexOf('startxref');
    const match = INFO_REF.exec(startxref === -1 ? region : region.slice(0, startxref));
    if (match !== null) {
      const objectNum = Number(match[1]);
      return Number.isSafeInteger(objectNum) ? objectNum : null;
    }
    if (at === 0) {
      // The window's first trailer, and it names no /Info. (lastIndexOf's
      // position is inclusive and never negative: at - 1 skips the trailer
      // just read without ever asking for a position before the text.)
      return null;
    }
    ceiling = at;
    from = at - 1;
  }
}

/** An /Info dictionary is small; the object scan caps its regions with it. */
const MAX_INFO_OBJECT_BYTES = 16 * 1024;

/**
 * The `/Title` or `/Author` value inside the `N 0 obj` dictionary the
 * trailer names (#643 review). A definition whose number only appears as
 * a longer number's tail ("110 0 obj" for object 1) is not it; the first
 * definition that yields a decodable value wins, and a region is never
 * walked twice — the scan is one pass whatever the window holds.
 */
function scanInfoObject(
  text: string,
  objectNum: number,
  keyword: '/Title' | '/Author',
): string | null {
  const needle = `${objectNum} 0 obj`;
  let from = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at === -1) {
      return null;
    }
    const before = at > 0 ? (text[at - 1] ?? '') : '';
    if (before >= '0' && before <= '9') {
      from = at + 1;
      continue;
    }
    const end = text.indexOf('endobj', at);
    const stop = end === -1 ? Math.min(text.length, at + MAX_INFO_OBJECT_BYTES) : end;
    const value = findInfoValue(text.slice(at, stop), keyword, 0);
    if (value !== null) {
      return value;
    }
    // The region is walked to its end; the next definition starts past it.
    from = stop;
  }
}

// Bounded lazy match: the element scan feeds it at most MAX_XMP_CONTENT
// characters, so the list-item walk over that is bounded work whatever
// the packet holds.
const XMP_LIST_ITEM = /<rdf:li\b[^>]*>([^<]{0,500})<\/rdf:li>/;

/** XMP content cap: a title longer than this is not a title (#643). */
const MAX_XMP_CONTENT = 2000;

function decodeXmpEntities(text: string): string {
  return text
    .replaceAll(/&#x([0-9a-fA-F]{1,6});/g, (_all, hex: string) => xmpCodePoint(parseInt(hex, 16)))
    .replaceAll(/&#(\d{1,7});/g, (_all, decimal: string) => xmpCodePoint(Number(decimal)))
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function xmpCodePoint(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 0x10ffff) {
    return '';
  }
  try {
    return String.fromCodePoint(value);
  } catch {
    return '';
  }
}

/**
 * The content of an XMP `<dc:title>` or `<dc:creator>` element, found by
 * hand so the scan is one pass (#643 review): a lazy-quantifier regex
 * turns a window full of opening tags into a quadratic scan — every start
 * position walks the attribute run and the content again. The first
 * element whose content is within MAX_XMP_CONTENT wins; an over-long one
 * is damage and the scan goes on past it.
 */
function scanXmpElement(text: string, field: 'title' | 'creator'): string | null {
  const open = `<dc:${field}`;
  const close = `</dc:${field}>`;
  let from = 0;
  for (;;) {
    const at = text.indexOf(open, from);
    if (at === -1) {
      return null;
    }
    const afterName = at + open.length;
    // eslint-disable-next-line security/detect-object-injection -- walk position in the bounded window text, never input
    const after = text[afterName];
    if (after !== undefined && /[A-Za-z0-9_]/.test(after)) {
      // A longer name — `<dc:titlealt` — is not the element.
      from = afterName;
      continue;
    }
    const gt = text.indexOf('>', afterName);
    if (gt === -1) {
      return null; // the attribute list never closes — nothing to read
    }
    const contentStart = gt + 1;
    const contentEnd = text.indexOf(close, contentStart);
    if (contentEnd === -1) {
      return null; // the element never closes — nothing to read
    }
    if (contentEnd - contentStart > MAX_XMP_CONTENT) {
      from = contentEnd + close.length; // over-long content is not a name
      continue;
    }
    return text.slice(contentStart, contentEnd);
  }
}

/**
 * The XMP packet's dc:title or dc:creator. A creator may be plain text
 * or an rdf:Seq — the first list item is the first author, and a packet
 * that strips to nothing says nothing.
 */
function scanXmp(text: string, field: 'title' | 'creator'): string | null {
  const inner = scanXmpElement(text, field);
  if (inner === null) {
    return null;
  }
  let value = inner;
  if (field === 'creator') {
    const listItem = XMP_LIST_ITEM.exec(inner);
    // Bounded to the XMP capture's own cap: `inner` never exceeds it, so this
    // strips what `<[^>]*>` would, and a run of `<` without a `>` cannot turn
    // the strip quadratic (#643).
    value = listItem?.[1] ?? inner.replaceAll(/<[^>]{0,2000}>/g, ' ');
  }
  return decodeXmpEntities(value);
}

/**
 * The usability gate (#643): a name is a name when it is not empty, not
 * control characters, not a placeholder — "Untitled", "Microsoft Word -
 * final2" — and not a paragraph. Whitespace runs collapse: XMP packets
 * are pretty-printed, and a title spans one line.
 */
function usableName(raw: string | null): string | null {
  if (raw === null) {
    return null;
  }
  const value = raw.replaceAll(/\s+/g, ' ').trim();
  if (value === '' || value.length > MAX_NAME_LENGTH) {
    return null;
  }
  // eslint-disable-next-line no-control-regex -- intentional \x00-\x1f + \x7f check: a name holding control or delete characters is not a name (#643's usability gate)
  if (/[\x00-\x1f\x7f]/.test(value)) {
    return null;
  }
  if (PLACEHOLDER_NAME.test(value)) {
    return null;
  }
  return value;
}

/**
 * The PDF's details, or null when the head window is not a PDF at all.
 * Candidates come in order — the /Info object the trailer names, read
 * from the head window then the tail's, then the XMP packet in either
 * window — and the first usable one wins per field (#643 review: /Title
 * is also the bookmark key, so only the trailer's object answers for it,
 * not any window scan). The trailer is sought in the tail's window first
 * and the head's after (#707 second review, point 4): a linearized PDF
 * names /Info at the file's start. Never throws: a window full of noise
 * answers all-null, and the file goes on with its path.
 */
export function parsePdfDetails(head: Uint8Array, tail: Uint8Array): PdfDetails | null {
  if (
    head.length < 5 ||
    head[0] !== 0x25 ||
    head[1] !== 0x50 ||
    head[2] !== 0x44 ||
    head[3] !== 0x46 ||
    head[4] !== 0x2d
  ) {
    return null; // not "%PDF-" — not a PDF, or too small to tell
  }
  const headText = Buffer.from(head).toString('latin1');
  const tailText = Buffer.from(tail).toString('latin1');
  const firstUsable = (candidates: Array<string | null>): string | null => {
    for (const candidate of candidates) {
      const usable = usableName(candidate);
      if (usable !== null) {
        return usable;
      }
    }
    return null;
  };
  // The trailer sits at the file's end, which the tail window always
  // holds; the object it names sits in either window. A linearized PDF
  // (#707 second review, point 4) is saved for fast web view and carries
  // its /Info-naming trailer at the file's START: when the tail's names no
  // /Info, the head window's gets the turn. The tail wins whenever it
  // names one — an incremental update rewrites the trailer at the end.
  const infoNum = trailerInfoObject(tailText) ?? trailerInfoObject(headText);
  const infoValues = (keyword: '/Title' | '/Author'): Array<string | null> =>
    infoNum === null
      ? [null, null]
      : [scanInfoObject(headText, infoNum, keyword), scanInfoObject(tailText, infoNum, keyword)];
  const title = firstUsable([
    ...infoValues('/Title'),
    scanXmp(headText, 'title'),
    scanXmp(tailText, 'title'),
  ]);
  const author = firstUsable([
    ...infoValues('/Author'),
    scanXmp(headText, 'creator'),
    scanXmp(tailText, 'creator'),
  ]);
  return { title, author };
}