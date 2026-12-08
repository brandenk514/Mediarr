import { describe, expect, it } from 'vitest';
import { isSameOrigin } from './csrf.js';

describe('isSameOrigin', () => {
  it('allows requests without an Origin header (non-browser clients)', () => {
    expect(isSameOrigin(undefined, 'mediarr.example.com')).toBe(true);
  });

  it('allows an Origin matching the Host header', () => {
    expect(isSameOrigin('https://mediarr.example.com', 'mediarr.example.com')).toBe(true);
  });

  it('matches port-sensitively', () => {
    expect(isSameOrigin('http://localhost:5173', 'localhost:5173')).toBe(true);
    expect(isSameOrigin('http://localhost:5173', 'localhost:3001')).toBe(false);
  });

  it('rejects cross-site origins', () => {
    expect(isSameOrigin('https://evil.example', 'mediarr.example.com')).toBe(false);
  });

  it('rejects malformed Origin headers', () => {
    expect(isSameOrigin('not a url', 'mediarr.example.com')).toBe(false);
  });

  it('rejects when Host is missing but Origin is present', () => {
    expect(isSameOrigin('https://mediarr.example.com', undefined)).toBe(false);
  });
});