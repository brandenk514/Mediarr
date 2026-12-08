import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from './crypto.js';

const KEY = randomBytes(32).toString('hex');
const OTHER_KEY = randomBytes(32).toString('hex');

describe('encryptSecret / decryptSecret', () => {
  it('round-trips a secret', () => {
    const plaintext = 'plex-token:s3cr3t-ünicode-🎬';
    const encrypted = encryptSecret(KEY, plaintext);
    expect(encrypted).not.toContain(plaintext);
    expect(decryptSecret(KEY, encrypted)).toBe(plaintext);
  });

  it('produces a different ciphertext each time (random IV)', () => {
    const a = encryptSecret(KEY, 'same-input');
    const b = encryptSecret(KEY, 'same-input');
    expect(a).not.toBe(b);
    expect(decryptSecret(KEY, a)).toBe(decryptSecret(KEY, b));
  });

  it('fails to decrypt with the wrong key', () => {
    const encrypted = encryptSecret(KEY, 'secret');
    expect(() => decryptSecret(OTHER_KEY, encrypted)).toThrow();
  });

  it('detects tampering with the ciphertext', () => {
    const encrypted = encryptSecret(KEY, 'secret');
    const parts = encrypted.split('.');
    const data = Buffer.from(parts[2]!, 'base64');
    data[0] = (data[0] ?? 0) ^ 0xff;
    parts[2] = data.toString('base64');
    expect(() => decryptSecret(KEY, parts.join('.'))).toThrow();
  });

  it('detects tampering with the auth tag', () => {
    const encrypted = encryptSecret(KEY, 'secret');
    const parts = encrypted.split('.');
    parts[1] = randomBytes(16).toString('base64');
    expect(() => decryptSecret(KEY, parts.join('.'))).toThrow();
  });

  it('rejects malformed payloads', () => {
    expect(() => decryptSecret(KEY, 'not-even-close')).toThrow(/Malformed/);
  });

  it('rejects invalid keys', () => {
    expect(() => encryptSecret('too-short', 'secret')).toThrow(/64 hex characters/);
    expect(() => encryptSecret('zz'.repeat(32), 'secret')).toThrow(/64 hex characters/);
  });
});