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
 * review, extended by #407): the codes a publisher's description and an
 * Audible blurb carry — the no-break space, the quotes, the dashes, the
 * ellipsis the first round named, and the Latin-1 letters an author's
 * name carries ("C&#233;telàux" written out as &eacute; and the like),
 * the copyright, registered and trade marks, the currency and symbol set
 * (#407: "é, ©, ™ and the like") — that the reader used to see as the
 * codes themselves. The set is what those two rounds name; any other
 * reference stays as written, the way the others beyond these do.
 */
const NAMED_ENTITIES: ReadonlyArray<readonly [entity: string, character: string]> = [
  ['&nbsp;', '\u00a0'],
  ['&iexcl;', '\u00a1'],
  ['&cent;', '\u00a2'],
  ['&pound;', '\u00a3'],
  ['&curren;', '\u00a4'],
  ['&yen;', '\u00a5'],
  ['&brvbar;', '\u00a6'],
  ['&sect;', '\u00a7'],
  ['&uml;', '\u00a8'],
  ['&copy;', '\u00a9'],
  ['&ordf;', '\u00aa'],
  ['&laquo;', '\u00ab'],
  ['&not;', '\u00ac'],
  ['&shy;', '\u00ad'],
  ['&reg;', '\u00ae'],
  ['&macr;', '\u00af'],
  ['&deg;', '\u00b0'],
  ['&plusmn;', '\u00b1'],
  ['&sup2;', '\u00b2'],
  ['&sup3;', '\u00b3'],
  ['&acute;', '\u00b4'],
  ['&micro;', '\u00b5'],
  ['&para;', '\u00b6'],
  ['&middot;', '\u00b7'],
  ['&cedil;', '\u00b8'],
  ['&sup1;', '\u00b9'],
  ['&ordm;', '\u00ba'],
  ['&raquo;', '\u00bb'],
  ['&frac14;', '\u00bc'],
  ['&frac12;', '\u00bd'],
  ['&frac34;', '\u00be'],
  ['&iquest;', '\u00bf'],
  ['&Agrave;', '\u00c0'],
  ['&Aacute;', '\u00c1'],
  ['&Acirc;', '\u00c2'],
  ['&Atilde;', '\u00c3'],
  ['&Auml;', '\u00c4'],
  ['&Aring;', '\u00c5'],
  ['&AElig;', '\u00c6'],
  ['&Ccedil;', '\u00c7'],
  ['&Egrave;', '\u00c8'],
  ['&Eacute;', '\u00c9'],
  ['&Ecirc;', '\u00ca'],
  ['&Euml;', '\u00cb'],
  ['&Igrave;', '\u00cc'],
  ['&Iacute;', '\u00cd'],
  ['&Icirc;', '\u00ce'],
  ['&Iuml;', '\u00cf'],
  ['&ETH;', '\u00d0'],
  ['&Ntilde;', '\u00d1'],
  ['&Ograve;', '\u00d2'],
  ['&Oacute;', '\u00d3'],
  ['&Ocirc;', '\u00d4'],
  ['&Otilde;', '\u00d5'],
  ['&Ouml;', '\u00d6'],
  ['&times;', '\u00d7'],
  ['&Oslash;', '\u00d8'],
  ['&Ugrave;', '\u00d9'],
  ['&Uacute;', '\u00da'],
  ['&Ucirc;', '\u00db'],
  ['&Uuml;', '\u00dc'],
  ['&Yacute;', '\u00dd'],
  ['&THORN;', '\u00de'],
  ['&szlig;', '\u00df'],
  ['&agrave;', '\u00e0'],
  ['&aacute;', '\u00e1'],
  ['&acirc;', '\u00e2'],
  ['&atilde;', '\u00e3'],
  ['&auml;', '\u00e4'],
  ['&aring;', '\u00e5'],
  ['&aelig;', '\u00e6'],
  ['&ccedil;', '\u00e7'],
  ['&egrave;', '\u00e8'],
  ['&eacute;', '\u00e9'],
  ['&ecirc;', '\u00ea'],
  ['&euml;', '\u00eb'],
  ['&igrave;', '\u00ec'],
  ['&iacute;', '\u00ed'],
  ['&icirc;', '\u00ee'],
  ['&iuml;', '\u00ef'],
  ['&eth;', '\u00f0'],
  ['&ntilde;', '\u00f1'],
  ['&ograve;', '\u00f2'],
  ['&oacute;', '\u00f3'],
  ['&ocirc;', '\u00f4'],
  ['&otilde;', '\u00f5'],
  ['&ouml;', '\u00f6'],
  ['&divide;', '\u00f7'],
  ['&oslash;', '\u00f8'],
  ['&ugrave;', '\u00f9'],
  ['&uacute;', '\u00fa'],
  ['&ucirc;', '\u00fb'],
  ['&uuml;', '\u00fc'],
  ['&yacute;', '\u00fd'],
  ['&thorn;', '\u00fe'],
  ['&yuml;', '\u00ff'],
  ['&lsquo;', '\u2018'],
  ['&rsquo;', '\u2019'],
  ['&ldquo;', '\u201c'],
  ['&rdquo;', '\u201d'],
  ['&dagger;', '\u2020'],
  ['&Dagger;', '\u2021'],
  ['&bull;', '\u2022'],
  ['&hellip;', '\u2026'],
  ['&prime;', '\u2032'],
  ['&Prime;', '\u2033'],
  ['&euro;', '\u20ac'],
  ['&larr;', '\u2190'],
  ['&uarr;', '\u2191'],
  ['&rarr;', '\u2192'],
  ['&darr;', '\u2193'],
  ['&harr;', '\u2194'],
  ['&trade;', '\u2122'],
  ['&loz;', '\u25ca'],
  ['&spades;', '\u2660'],
  ['&clubs;', '\u2663'],
  ['&hearts;', '\u2665'],
  ['&diams;', '\u2666'],
  ['&ndash;', '\u2013'],
  ['&mdash;', '\u2014'],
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