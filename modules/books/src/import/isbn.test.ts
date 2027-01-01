import { describe, expect, it } from 'vitest';
import { normalizeIsbn } from './isbn.js';

describe('normalizeIsbn (#643 review: labels and fake ISBNs)', () => {
  it('takes the ISBN off the labels identifiers carry', () => {
    // #643 review: urn:isbn:9780441172719 gave no ISBN — the label the
    // EPUB identifiers and pandoc write comes off, and the digits answer.
    expect(normalizeIsbn('urn:isbn:9780441172719')).toEqual({
      isbn10: null,
      isbn13: '9780441172719',
    });
    expect(normalizeIsbn('isbn:9780441172719')).toEqual({
      isbn10: null,
      isbn13: '9780441172719',
    });
    expect(normalizeIsbn('ISBN 9780441172719')).toEqual({
      isbn10: null,
      isbn13: '9780441172719',
    });
    expect(normalizeIsbn('urn:ISBN:0441013597')).toEqual({
      isbn10: '0441013597',
      isbn13: null,
    });
  });

  it('strips hyphens and whitespace, and uppercases an X check digit', () => {
    expect(normalizeIsbn('978-0-441-01359-3')).toEqual({
      isbn10: null,
      isbn13: '9780441013593',
    });
    expect(normalizeIsbn('0441013597')).toEqual({ isbn10: '0441013597', isbn13: null });
    expect(normalizeIsbn('080442957x')).toEqual({ isbn10: '080442957X', isbn13: null });
  });

  it('refuses ISBNs that do not verify', () => {
    // #643 review: an all-zero run passes the arithmetic — the 978/979
    // prefix rule refuses it, and the ISBN-10's own all-zero run is
    // refused outright. A made-up ISBN links files to the wrong book.
    expect(normalizeIsbn('0000000000000')).toEqual({ isbn10: null, isbn13: null });
    expect(normalizeIsbn('0000000000')).toEqual({ isbn10: null, isbn13: null });
    // A 13-digit value that does not start 978/979 is no ISBN-13.
    expect(normalizeIsbn('9770441013594')).toEqual({ isbn10: null, isbn13: null });
    // A check digit that does not add up is no ISBN.
    expect(normalizeIsbn('9780441013594')).toEqual({ isbn10: null, isbn13: null });
    expect(normalizeIsbn('0441013593')).toEqual({ isbn10: null, isbn13: null });
    // Not an ISBN shape at all.
    expect(normalizeIsbn('not-an-isbn')).toEqual({ isbn10: null, isbn13: null });
    expect(normalizeIsbn('12345')).toEqual({ isbn10: null, isbn13: null });
  });

  it('keeps a 979 start, which is bookland too', () => {
    expect(normalizeIsbn('9791090636071')).toEqual({
      isbn10: null,
      isbn13: '9791090636071',
    });
  });
});
