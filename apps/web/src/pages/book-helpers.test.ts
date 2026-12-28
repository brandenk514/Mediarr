import { describe, expect, it } from 'vitest';
import { bookFormatLabel, bookQualityBadgeText } from './book-helpers';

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
