import { describe, expect, it } from 'vitest';
import { connectionOptionsFromUrl } from './connection.js';

describe('connectionOptionsFromUrl', () => {
  it('parses a basic redis URL', () => {
    expect(connectionOptionsFromUrl('redis://redis:6379')).toEqual({
      host: 'redis',
      port: 6379,
    });
  });

  it('defaults host and port', () => {
    expect(connectionOptionsFromUrl('redis://')).toEqual({ host: '127.0.0.1', port: 6379 });
  });

  it('parses username, password, and database number', () => {
    expect(
      connectionOptionsFromUrl('redis://user:s3cret@cache:1234/2'),
    ).toEqual({ host: 'cache', port: 1234, username: 'user', password: 's3cret', db: 2 });
  });

  it('decodes percent-encoded credentials', () => {
    expect(connectionOptionsFromUrl('redis://user:p%40ss@host:6379')).toMatchObject({
      username: 'user',
      password: 'p@ss',
    });
  });

  it('enables TLS and uses the default secure port for rediss://', () => {
    expect(connectionOptionsFromUrl('rediss://secure.host')).toEqual({
      host: 'secure.host',
      port: 6380,
      tls: {},
    });
  });

  it('rejects unsupported protocols', () => {
    expect(() => connectionOptionsFromUrl('http://localhost:6379')).toThrow(/Unsupported Redis protocol/);
  });

  it('rejects a non-integer database number', () => {
    expect(() => connectionOptionsFromUrl('redis://localhost:6379/abc')).toThrow(/Invalid Redis database/);
  });
});