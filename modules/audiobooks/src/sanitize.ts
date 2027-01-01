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
 * off, the text between the tags standing as it is. That is the OPF
 * reader's description pass (#405) extended to a whole value: tags come
 * off without leaving their place behind.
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

const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';
const CDATA_OPEN = '<![CDATA[';
const CDATA_CLOSE = ']]>';

/**
 * Cleans one description to the plain text it stands for: no script or
 * style content, no comments, no tags, no NUL — the byte sequence Postgres
 * text rejects, which a hand-written value can carry. The text between the
 * markup stands as it is, trimmed; an empty value stays empty, and the
 * caller decides what empty means for it.
 */
export function sanitizeAudiobookDescription(text: string): string {
  let current = text.replaceAll('\u0000', '');
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const stripped = stripOnce(decodeEntities(current));
    if (stripped === current) break;
    current = stripped;
  }
  return current.trim();
}

/**
 * One decode's worth of cleaning: the CDATA wrappers come off, the
 * comments and the dropped elements' spans come off, and the tags that
 * remain come off. Linear in the value whatever it holds.
 */
function stripOnce(text: string): string {
  const unwrapped = text.replaceAll(CDATA_OPEN, '').replaceAll(CDATA_CLOSE, '');
  return stripTags(stripComments(dropElements(unwrapped)));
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
 * Takes every tag off the text, by position and not by pattern: each run
 * from a `<` to the next `>` comes off, and the scan moves on past it —
 * the OPF reader's strip, one pass whatever the text holds (#405 review's
 * CodeQL finding). A `<` whose `>` never comes stays as written: it is
 * damage, and the text around it stands.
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