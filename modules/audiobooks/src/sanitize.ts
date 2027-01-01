/**
 * Cleaning a book's description before it is written (M24, issue #408) —
 * pure logic, no I/O.
 *
 * Descriptions arrive as HTML: a provider wraps its blurb in markup, and a
 * sidecar file keeps whatever the publisher wrote. Every reader of a
 * description — the web page, the API answer — must get safe text, so the
 * write side turns the value into plain text: the content of `script` and
 * `style` elements comes off with them, comments come off, and every
 * remaining tag — and the event-handler attributes it carries — is taken
 * off, the text between the tags standing as it is.
 *
 * The cleaning keeps the shape of the text, not only its safety (#408
 * review — the old strip damaged ordinary descriptions): the elements
 * whose end is a line break — `p`, `div`, `li`, the headings, and `br` —
 * leave a line break behind, and repeated breaks collapse into one; the
 * common named entities decode with the numeric and XML ones, so a
 * publisher's `&rsquo;` is a quote and not a code; and a `<` opens a tag
 * only when a letter, a `/`, a `!` or a `?` follows it — the way a browser
 * reads it — so `Price < 5` and `I <3 this` stand as text. A tag whose
 * `>` never comes takes the rest of the value with it: the event-handler
 * content inside an unclosed tag goes, the way the issue asks.
 *
 * The cleaning is a fixed point, not one pass. A value escaped twice —
 * `&amp;lt;script&amp;gt;` — only becomes a tag after the first decode, and
 * a sanitizer that strips tags once would leave it behind as text (#405
 * review's "decode → strip → decode, so a re-encoded `<script>` cannot
 * survive"). Each pass decodes the entities, then strips, and the passes
 * repeat until the value stops changing — capped at three, so damaged
 * input cannot spin, and an escape deeper than three layers stays inert
 * text: a reader that renders a description as text — the only safe way to
 * render one — never runs it.
 *
 * A pass takes one reassembly layer off, and a value that carries more
 * layers than the cap peels ends the passes holding a `<` that opens a
 * tag: `<<<<x>x>x>img src=x onerror=alert(1)>` loses a `<x>` per pass, and
 * the last `<` ends up in front of a working tag (#408 review). The sweep
 * after the passes takes the `<` off every tag-start that remains, so the
 * stored value is text and no tag, whatever layers the value carried.
 *
 * Every step is a position scan — `indexOf` over markers, no backtracking
 * pattern — the sidecar readers' CodeQL posture (#405 review): a
 * description can be as large as a sidecar, and a pattern that walks one
 * went quadratic on a value full of `<`.
 */

import { decodeEntities } from './reading/entities.js';

/** How many decode-and-strip passes a value gets before it is taken as stable. */
const MAX_PASSES = 3;

/** The elements whose whole span — opening tag, content, closing tag — comes off. */
const DROPPED_ELEMENTS = ['script', 'style'] as const;

/**
 * The elements whose end carries a line break (#408 review): the blocks a
 * publisher's markup separates text with. Without the break the tags came
 * off and the sentences ran together — "First sentence.Second one" — and
 * the reader could not tell where one ended and the next began.
 */
const LINE_BREAK_ELEMENTS = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br']);

const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';
const CDATA_OPEN = '<![CDATA[';
const CDATA_CLOSE = ']]>';

/**
 * The characters that open a tag behind a `<`: a letter, a `/`, a `!` or a
 * `?` — the way a browser reads it (#408 review). One character class for
 * the two readers of the rule: `findTagStart`, which takes the tag off,
 * and the sweep, which takes the `<` off whatever is left (#408 review).
 */
const TAG_OPEN_CHAR = /[A-Za-z/!?]/;

/**
 * Cleans one description to the plain text it stands for: no script or
 * style content, no comments, no tags, no NUL — the byte sequence Postgres
 * text rejects, which a hand-written value can carry. The text between the
 * markup stands as it is, with the line breaks its elements end in; an
 * empty value stays empty, and the caller decides what empty means for it.
 * The sweep after the passes takes the `<` off every tag-start that
 * remains, so no tag survives the cleaning — however many reassembly
 * layers the value carried (#408 review).
 */
export function sanitizeAudiobookDescription(text: string): string {
  let current = text.replaceAll('\u0000', '');
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const stripped = stripOnce(decodeEntities(current));
    if (stripped === current) break;
    current = stripped;
  }
  return stripStrayTagOpens(current).trim();
}

/**
 * One decode's worth of cleaning: the CDATA wrappers come off, the
 * comments and the dropped elements' spans come off, the tags that remain
 * come off — with the line breaks their elements end in — and the breaks
 * collapse. Linear in the value whatever it holds.
 */
function stripOnce(text: string): string {
  const unwrapped = text.replaceAll(CDATA_OPEN, '').replaceAll(CDATA_CLOSE, '');
  return collapseLineBreaks(stripTags(stripComments(dropElements(unwrapped))));
}

/**
 * Takes every comment off, content and all: a comment runs from `<!--` to
 * the next `-->`, and one whose `-->` never comes takes the rest of the
 * value with it, the way the HTML tokenizer ends an open comment.
 */
function stripComments(text: string): string {
  let result = '';
  let last = 0;
  for (;;) {
    const at = text.indexOf(COMMENT_OPEN, last);
    if (at === -1) break;
    const close = text.indexOf(COMMENT_CLOSE, at + COMMENT_OPEN.length);
    result += text.slice(last, at);
    if (close === -1) return result;
    last = close + COMMENT_CLOSE.length;
  }
  return result + text.slice(last);
}

/**
 * Takes every `script` and `style` element off — opening tag, content and
 * closing tag — the content with it, because that content is code, not
 * text. An element whose closing tag never comes takes the rest of the
 * value with it: the HTML tokenizer keeps script data open to the end, and
 * the rest of the value is inside it.
 *
 * The names match on a word boundary — `<script` followed by whitespace,
 * `/`, `>` or the end of the value — so `<scripture>` is an element of its
 * own and stands, the way the HTML tokenizer reads it.
 */
function dropElements(text: string): string {
  let result = text;
  for (const name of DROPPED_ELEMENTS) {
    result = dropElement(result, name);
  }
  return result;
}

function dropElement(text: string, name: string): string {
  let result = '';
  let last = 0;
  for (;;) {
    const at = findTagOpen(text, name, last);
    if (at === -1) break;
    const close = findClosingTag(text, name, at + 1 + name.length);
    result += text.slice(last, at);
    if (close === -1) return result;
    last = close;
  }
  return result + text.slice(last);
}

/**
 * The position of an opening `<name` — case-insensitive, on a word
 * boundary — at or behind `from`, or -1. The boundary is what keeps
 * `<scripture>` out: the character behind the name must be whitespace, a
 * slash, a `>` or the end of the value, the way the HTML tokenizer ends a
 * tag name.
 */
function findTagOpen(text: string, name: string, from: number): number {
  for (let at = text.indexOf('<', from); at !== -1; at = text.indexOf('<', at + 1)) {
    const nameAt = at + 1;
    if (
      text.slice(nameAt, nameAt + name.length).toLowerCase() === name &&
      isBoundary(text.at(nameAt + name.length))
    ) {
      return at;
    }
  }
  return -1;
}

/**
 * The position just past a closing `</name…>` — case-insensitive, on the
 * same word boundary — at or behind `from`, or -1 when the element is
 * never closed.
 */
function findClosingTag(text: string, name: string, from: number): number {
  for (let at = text.indexOf('<', from); at !== -1; at = text.indexOf('<', at + 1)) {
    if (text.at(at + 1) !== '/') continue;
    const nameAt = at + 2;
    if (
      text.slice(nameAt, nameAt + name.length).toLowerCase() !== name ||
      !isBoundary(text.at(nameAt + name.length))
    ) {
      continue;
    }
    const close = text.indexOf('>', nameAt + name.length);
    return close === -1 ? text.length : close + 1;
  }
  return -1;
}

/** Whether the character ends a tag name: whitespace, a slash, a `>`, or none. */
function isBoundary(char: string | undefined): boolean {
  return (
    char === undefined ||
    char === ' ' ||
    char === '\t' ||
    char === '\n' ||
    char === '\r' ||
    char === '\f' ||
    char === '/' ||
    char === '>'
  );
}

/**
 * The position of the next `<` that opens a tag — one a letter, a `/`, a
 * `!` or a `?` follows it — at or behind `from`, or -1 (#408 review): a
 * `<` beside anything else is the text a browser keeps it as, so `Price
 * < 5` and `I <3 this` stand as written and the old strip, which took the
 * span between any two `<` and `>` off, no longer eats them.
 */
function findTagStart(text: string, from: number): number {
  for (let at = text.indexOf('<', from); at !== -1; at = text.indexOf('<', at + 1)) {
    if (TAG_OPEN_CHAR.test(text.charAt(at + 1))) return at;
  }
  return -1;
}

/**
 * The sweep after the passes (#408 review): a pass takes one reassembly
 * layer off — `<<<<x>x>x>img src=x onerror=alert(1)>` loses a `<x>` each
 * pass — and a value that carries more layers than the cap peels ends the
 * passes holding a `<` that opens a tag once the layer behind it went:
 * the review's value ends at `<img src=x onerror=alert(1)>`, a working
 * tag no pass removed. The sweep takes the `<` off every tag-start that
 * remains — the one a reader of the value, not of the input, would find —
 * so the value holds text and no tag: the `<` goes, and the tag's content
 * stands as the plain text it is.
 *
 * The sweep reads the value right to left and decides each `<` against
 * the value it ends up in: a removed `<` exposes the one behind it —
 * `<<x>` would end as `<x>`, a tag, if the sweep read left to right —
 * and the right-to-left order decides the exposed one too, against the
 * same character it keeps, so the result holds no tag-start whatever. One
 * pass over the value's characters, linear whatever it holds — the
 * position-scan posture the rest of the file keeps, so a long value full
 * of `<` finishes in one sweep.
 */
function stripStrayTagOpens(text: string): string {
  if (!text.includes('<')) return text;
  // The sweep builds the value from its end: `kept` collects the
  // characters that stay, in the order the sweep meets them, and the
  // result is that list reversed. The character a position ends up
  // beside in the result is the one the sweep decided against last —
  // a `<` is a tag-start only against the character that stands behind
  // it there.
  const kept: string[] = [];
  let right: string | undefined;
  for (let at = text.length - 1; at >= 0; at -= 1) {
    const char = text.charAt(at);
    if (char === '<' && right !== undefined && TAG_OPEN_CHAR.test(right)) {
      // The removed `<` changes what the position behind it ends up
      // beside: the character the removed one stood against stays the
      // one behind it stands against, and the decision reads it.
      continue;
    }
    kept.push(char);
    right = char;
  }
  kept.reverse();
  return kept.join('');
}

/**
 * Whether the tag at `content` — the text between its `<` and its `>` —
 * is one whose end carries a line break (#408 review): an optional `/`,
 * then the name up to the first whitespace or slash, lowercased — the way
 * the tokenizer ends a tag name, so `<br/>` and `<div class="x">` read as
 * their elements are.
 */
function isLineBreakTag(content: string): boolean {
  const name = content.replace(/^\//, '').split(/[\s/]/)[0] ?? '';
  return LINE_BREAK_ELEMENTS.has(name.toLowerCase());
}

/**
 * Takes every tag off the text, by position and not by pattern: a
 * tag-like `<` — one a letter, a `/`, a `!` or a `?` follows — runs to the
 * next `>` and comes off, and the scan moves on past it. The tags whose
 * element ends in a line break leave one behind, and the breaks collapse
 * (#408 review). A tag-like `<` whose `>` never comes takes the rest of
 * the value with it: the event-handler content inside an unclosed tag
 * goes, the way the issue asks — the old strip left such a tag as written
 * text, and the handler the publisher's markup carried stood visible.
 */
function stripTags(text: string): string {
  let result = '';
  let last = 0;
  let closed = true;
  for (;;) {
    const at = findTagStart(text, last);
    if (at === -1) break;
    const close = text.indexOf('>', at + 1);
    result += text.slice(last, at);
    if (close === -1) {
      closed = false;
      break;
    }
    if (isLineBreakTag(text.slice(at + 1, close))) result += '\n';
    last = close + 1;
  }
  return collapseLineBreaks(closed ? result + text.slice(last) : result);
}

/**
 * Collapses the line breaks and the whitespace around them into one break
 * (#408 review): the blocks leave a break where they end, the text between
 * them carries its own, and a run of the two is one line break — the way
 * the reader shows it. A position scan over the value's characters, the
 * way the rest of the file scans, so a description full of whitespace
 * finishes in one pass.
 */
function collapseLineBreaks(text: string): string {
  if (!text.includes('\n')) return text;
  const out: string[] = [];
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    at += 1;
    if (char !== '\n') {
      out.push(char);
      continue;
    }
    // The break stands for the run around it: the spaces and tabs behind
    // it come off what is built, and the breaks and whitespace in front of
    // it are skipped.
    while (out.length > 0) {
      const last = out[out.length - 1] ?? '';
      if (last !== ' ' && last !== '\t') break;
      out.pop();
    }
    while (
      at < text.length &&
      (text.charAt(at) === '\n' || text.charAt(at) === ' ' || text.charAt(at) === '\t')
    ) {
      at += 1;
    }
    out.push('\n');
  }
  return out.join('');
}