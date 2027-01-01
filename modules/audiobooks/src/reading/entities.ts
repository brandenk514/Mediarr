/**
 * The character references the sidecar readers decode (M24, issue #405) —
 * pure logic, no I/O. One decoder for the readers that share it: the OPF
 * parser (#405) and the description sanitizer (#408) decode through the
 * same code, so a reference a reader leaves alone stays left alone
 * everywhere.
 */

/**
 * The character a numeric reference names, or '' when it names none: zero
 * is no character (a NUL is the byte sequence Postgres text rejects, and
 * `&#0;` in a sidecar used to carry one to the store), the surrogate range
 * is no character at all, and anything past the widest code point is not
 * one either.
 */
export function codePoint(value: number): string {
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
 * The common HTML named references beyond the five XML entities (#408
 * review): the codes a publisher's description carries — the no-break
 * space, the quotes, the dashes, the ellipsis — that the reader used to
 * see as the codes themselves. The set is what the review names; any
 * other reference stays as written, the way the others beyond these do.
 */
const NAMED_ENTITIES: ReadonlyArray<readonly [entity: string, character: string]> = [
  ['&nbsp;', '\u00a0'],
  ['&lsquo;', '\u2018'],
  ['&rsquo;', '\u2019'],
  ['&ldquo;', '\u201c'],
  ['&rdquo;', '\u201d'],
  ['&ndash;', '\u2013'],
  ['&mdash;', '\u2014'],
  ['&hellip;', '\u2026'],
];

/**
 * Decodes the numeric character references, the named references above,
 * and the five XML entities, &amp; last: "&amp;lt;" is the literal "&lt;"
 * text, never "<" — and the named references decode before &amp; for the
 * same reason, so "&amp;nbsp;" is the escaped "&nbsp;" text and the next
 * pass decodes it. Every other entity reference stays as written — the
 * readers never reach out for a DTD, so an external entity cannot be
 * resolved.
 */
export function decodeEntities(text: string): string {
  let result = text
    .replaceAll(/&#x([0-9a-fA-F]{1,6});/g, (_all, hex: string) => codePoint(parseInt(hex, 16)))
    .replaceAll(/&#(\d{1,7});/g, (_all, decimal: string) => codePoint(Number(decimal)));
  for (const [entity, character] of NAMED_ENTITIES) {
    result = result.replaceAll(entity, character);
  }
  return result
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}