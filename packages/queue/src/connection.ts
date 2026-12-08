import type { ConnectionOptions } from 'bullmq';

/**
 * Parses a redis:// or rediss:// URL into BullMQ/ioredis connection options.
 * Kept separate from queue creation so the parsing rules are unit-testable.
 */
export function connectionOptionsFromUrl(url: string): ConnectionOptions {
  const parsed = new URL(url);
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error(`Unsupported Redis protocol "${parsed.protocol}" (expected redis: or rediss:)`);
  }

  const options: ConnectionOptions = {
    host: parsed.hostname || '127.0.0.1',
    port: parsed.port ? Number(parsed.port) : parsed.protocol === 'rediss:' ? 6380 : 6379,
  };

  if (parsed.username) options.username = decodeURIComponent(parsed.username);
  if (parsed.password) options.password = decodeURIComponent(parsed.password);

  if (parsed.pathname.length > 1) {
    const db = Number(parsed.pathname.slice(1));
    if (!Number.isInteger(db) || db < 0) {
      throw new Error(`Invalid Redis database number in "${url}"`);
    }
    options.db = db;
  }

  if (parsed.protocol === 'rediss:') options.tls = {};

  return options;
}