import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RELEASE_DATE_COUNTRY,
  parseStoredReleaseDateCountry,
} from './store.js';

describe('movie settings (#519)', () => {
  it('defaults to US — the release-date country the rule reads', () => {
    expect(DEFAULT_RELEASE_DATE_COUNTRY).toBe('US');
  });

  it('parses stored countries', () => {
    expect(parseStoredReleaseDateCountry('US')).toBe('US');
    expect(parseStoredReleaseDateCountry('DE')).toBe('DE');
  });

  it('defaults to US when no country is stored', () => {
    expect(parseStoredReleaseDateCountry(null)).toBe(DEFAULT_RELEASE_DATE_COUNTRY);
  });

  it('rejects corrupted country values', () => {
    // Wrong shapes, and a well-formed code that names no country.
    for (const value of ['us', 'USA', '', 'U1', 'ÜS', 'UK']) {
      expect(() => parseStoredReleaseDateCountry(value), value).toThrow(
        'Stored movie release-date country is invalid',
      );
    }
  });

  it('names the corrupt setting in a code that job-failure logging records', () => {
    expect(() => parseStoredReleaseDateCountry('us')).toThrow(
      expect.objectContaining({ code: 'invalid_setting.movies.release-date-country' }),
    );
  });
});