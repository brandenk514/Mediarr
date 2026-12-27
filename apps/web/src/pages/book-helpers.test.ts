import { describe, expect, it } from 'vitest';
import {
  bookFormatLabel,
  bookQualityBadgeText,
  wantedEditionLabel,
} from './book-helpers';

describe('bookQualityBadgeText', () => {
  it('renders the format label, uppercased', () => {
    expect(bookQualityBadgeText({ format: 'epub', gradedFrom: 'filename' })).toBe('EPUB');
    expect(bookQualityBadgeText({ format: 'pdf', gradedFrom: 'filename' })).toBe('PDF');
  });

  it('renders no badge for ungraded rows', () => {
    expect(bookQualityBadgeText(null)).toBeNull();
  });
});

describe('bookFormatLabel', () => {
  it('uppercases the catalog format', () => {
    expect(bookFormatLabel('mobi')).toBe('MOBI');
  });
});

describe('wantedEditionLabel', () => {
  it('prefers the ISBN-13 identifier', () => {
    expect(
      wantedEditionLabel({ isbn13: '9780345418265', isbn10: '034541826X', format: 'epub' }),
    ).toBe('9780345418265');
  });

  it('falls back to the ISBN-10 then the raw format token', () => {
    expect(wantedEditionLabel({ isbn13: null, isbn10: '034541826X', format: 'epub' })).toBe(
      '034541826X',
    );
    expect(wantedEditionLabel({ isbn13: null, isbn10: null, format: 'fb2' })).toBe('fb2');
  });

  it('renders a placeholder for editions without any identifier', () => {
    expect(wantedEditionLabel({ isbn13: null, isbn10: null, format: null })).toBe(
      'Unknown edition',
    );
  });
});
