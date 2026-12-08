import { Redis } from 'ioredis';

export function createRedisClient(url: string): Redis {
  return new Redis(url, {
    // BullMQ workers require this; harmless for session use.
    maxRetriesPerRequest: null,
  });
}