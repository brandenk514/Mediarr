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
 * Decodes the numeric character references and the five XML entities,
 * &amp; last: "&amp;lt;" is the literal "&lt;" text, never "<". Every other
 * entity reference stays as written — the readers never reach out for a
 * DTD, so an external entity cannot be resolved.
 */
export function decodeEntities(text: string): string {
  return text
    .replaceAll(/&#x([0-9a-fA-F]{1,6});/g, (_all, hex: string) => codePoint(parseInt(hex, 16)))
    .replaceAll(/&#(\d{1,7});/g, (_all, decimal: string) => codePoint(Number(decimal)))
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}