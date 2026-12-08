import { pino } from 'pino';
import type { ServerConfig } from '../config.js';

export function createLogger(config: Pick<ServerConfig, 'logLevel' | 'nodeEnv'>) {
  return pino({
    level: config.logLevel,
    base: { service: 'mediarr-server' },
  });
}

export type Logger = ReturnType<typeof createLogger>;