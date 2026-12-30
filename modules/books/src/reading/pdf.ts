/**
 * The details a PDF carries (M25, issue #643): the /Info dictionary's
 * Title and Author, and the XMP packet's dc:title/dc:creator. Only when
 * they look usable — a placeholder ("Microsoft Word - final2", #643's
 * named case; "Untitled") names nothing, and in a library that matches on
 * title and author a wrong name is worse than the path's name, which is
 * what the file falls back to.
 *
 * The scan is over two bounded windows the reader reads — the file's head
 * and tail. /Info dictionaries and XMP packets live in either; a metadata
 * stream inside a compressed object stream is out of reach, and the file
 * goes on with its path. The scan is textual, in the NFO posture (#640):
 * nothing external, nothing executed, and the windows are capped before
 * they are read (MAX_PDF_SCAN_WINDOW_BYTES is that contract).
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
 * The literal string that starts at `open` (the opening paren): a
 * balanced-paren walk, because a literal may hold parens, with the
 * escapes decoded as the PDF spec writes them — \n \r \t \b \( \) \\,
 * octal \ddd, and a backslash-newline line continuation that vanishes.
 */
function findLiteralString(text: string, open: number): string | null {
  let depth = 1;
  const parts: number[] = [];
  let i = open + 1;
  while (i < text.length) {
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
        while (j < text.length && octal.length < 3 && (text[j] ?? '') >= '0' && (text[j] ?? '') <= '7') {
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
      idx = j + 1; // unterminated — go on past it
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

// Bounded lazy matches: the inner length caps keep a window full of
// opening tags without closers from turning the scan quadratic.
const XMP_TITLE = /<dc:title\b[^>]*>([\s\S]{0,2000}?)<\/dc:title>/;
const XMP_CREATOR = /<dc:creator\b[^>]*>([\s\S]{0,2000}?)<\/dc:creator>/;
const XMP_LIST_ITEM = /<rdf:li\b[^>]*>([^<]{0,500})<\/rdf:li>/;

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
 * The XMP packet's dc:title or dc:creator. A creator may be plain text
 * or an rdf:Seq — the first list item is the first author, and a packet
 * that strips to nothing says nothing.
 */
function scanXmp(text: string, field: 'title' | 'creator'): string | null {
  const pattern = field === 'title' ? XMP_TITLE : XMP_CREATOR;
  const inner = pattern.exec(text)?.[1];
  if (inner === undefined) {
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
 * Candidates come in order — the head's /Info, the tail's /Info, then the
 * XMP packet in either window — and the first usable one wins per field.
 * Never throws: a window full of noise answers all-null, and the file
 * goes on with its path.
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
  const title = firstUsable([
    findInfoValue(headText, '/Title', 0),
    findInfoValue(tailText, '/Title', 0),
    scanXmp(headText, 'title'),
    scanXmp(tailText, 'title'),
  ]);
  const author = firstUsable([
    findInfoValue(headText, '/Author', 0),
    findInfoValue(tailText, '/Author', 0),
    scanXmp(headText, 'creator'),
    scanXmp(tailText, 'creator'),
  ]);
  return { title, author };
}