import { describe, expect, it } from 'vitest';
import type { Request } from 'express';
import { loginUserKey } from './rate-limit.js';

describe('loginUserKey', () => {
  it('extracts and normalizes the targeted username', () => {
    const req = { body: { username: 'Admin' } } as unknown as Request;
    expect(loginUserKey(req)).toBe('admin');
  });

  it('caps the key length', () => {
    const req = { body: { username: 'x'.repeat(100) } } as unknown as Request;
    expect(loginUserKey(req)).toHaveLength(64);
  });

  it('falls back to "unknown" for missing or malformed usernames', () => {
    expect(loginUserKey({ body: { username: 42 } } as unknown as Request)).toBe('unknown');
    expect(loginUserKey({ body: undefined } as unknown as Request)).toBe('unknown');
    expect(loginUserKey({} as unknown as Request)).toBe('unknown');
  });
});