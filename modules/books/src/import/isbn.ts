const ISBN_13_PATTERN = /^\d{13}$/;
// An ISBN-10 check digit may be 'X'; normalization uppercases it.
const ISBN_10_PATTERN = /^\d{9}[\dX]$/;
// The label an identifier carries (#643 review): the EPUB's `urn:isbn:`,
// and the `isbn:` / `ISBN ` labels tools and publishers write. Stripped
// from the compacted value, before the shapes are tested.
const ISBN_LABEL = /^(?:urn:isbn:|isbn:|isbn)/i;

export interface NormalizedIsbn {
  isbn10: string | null;
  isbn13: string | null;
}

const NO_ISBN: NormalizedIsbn = { isbn10: null, isbn13: null };

/**
 * An ISBN as a file or a provider writes it → the tracked isbn10/isbn13 columns. Hyphen and
 * whitespace grouping separators are stripped, and an identifier label
 * (`urn:isbn:`, `isbn:`, `ISBN `) comes off first — pandoc and the EPUB
 * identifiers both write the label with the digits (#643 review). A
 * 13-digit value lands in isbn13, a 10-character value in isbn10 — but
 * only when it verifies (#643 review): an ISBN-13 must start 978 or 979
 * and carry the mod-10 check digit, an ISBN-10 the mod-11 one, and an
 * all-zero run is refused outright. A made-up ISBN links files to the
 * wrong book, so a value that fails the check is never stored — like
 * short, long or otherwise non-ISBN noise it yields both null, and the
 * store's fill-never-wipe semantics keep whatever was tracked.
 */
export function normalizeIsbn(raw: string): NormalizedIsbn {
  const compact = raw.replaceAll(/[-\s]/g, '').toUpperCase().replace(ISBN_LABEL, '');
  if (ISBN_13_PATTERN.test(compact)) {
    return isIsbn13(compact) ? { isbn10: null, isbn13: compact } : NO_ISBN;
  }
  if (ISBN_10_PATTERN.test(compact)) {
    return isIsbn10(compact) ? { isbn10: compact, isbn13: null } : NO_ISBN;
  }
  return NO_ISBN;
}

/**
 * Whether a 13-digit value is a real ISBN-13 (#643 review): the 978/979
 * bookland prefix and the mod-10 check digit — weights 1 and 3 over the
 * first twelve, the check making the whole sum a multiple of ten. The
 * prefix rule alone refuses the all-zero run ("0000000000000"), which
 * the arithmetic would happily pass.
 */
function isIsbn13(value: string): boolean {
  if (!value.startsWith('978') && !value.startsWith('979')) {
    return false;
  }
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    // eslint-disable-next-line security/detect-object-injection -- walk position over the fixed-width ISBN digits, never input
    sum += Number(value[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return (10 - (sum % 10)) % 10 === Number(value[12]);
}

/**
 * Whether a 10-character value is a real ISBN-10 (#643 review): the mod-11
 * check digit — weights 10 down to 2 over the first nine, 'X' standing
 * for ten — and not the all-zero run, which the arithmetic passes but no
 * book carries.
 */
function isIsbn10(value: string): boolean {
  if (value === '0000000000') {
    return false;
  }
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    // eslint-disable-next-line security/detect-object-injection -- walk position over the fixed-width ISBN digits, never input
    sum += Number(value[i]) * (10 - i);
  }
  const check = value[9] === 'X' ? 10 : Number(value[9]);
  return (sum + check) % 11 === 0;
}
