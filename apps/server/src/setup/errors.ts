import type { Express, NextFunction, Request, Response } from 'express';
import type { Logger } from '../lib/logger.js';
import { RedisTimeoutError } from '../lib/redis.js';

/** The answers when no route matched or one failed. Must come last. */
export function setupErrors(app: Express, logger: Logger): void {
  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof RedisTimeoutError) {
      logger.warn('Redis does not answer, so a request failed');
      // Not a 401: the sessions are still there, they only can't be read.
      if (!res.headersSent) res.status(503).json({ error: 'redis_unavailable' });
      return;
    }
    const clientError = clientRequestError(error);
    if (!clientError) {
      logger.error({ err: error }, 'Unhandled request error');
    }
    if (res.headersSent) return;
    if (clientError) {
      res.status(clientError.status).json({ error: clientError.code });
      return;
    }
    res.status(500).json({ error: 'internal_error' });
  });
}

/**
 * Request-body mistakes body-parser tags with types of its own (issue
 * #291): malformed JSON and bodies over the express.json limit. They are
 * the client's error, not a server fault — answer with the matching status
 * and a static code instead of a 500, and keep them out of the error log:
 * request logging is mounted ahead of express.json, so pino-http's access
 * line already records the request and its status.
 */
function clientRequestError(error: unknown): { status: number; code: string } | null {
  const type = (error as { type?: unknown }).type;
  if (type === 'entity.parse.failed') return { status: 400, code: 'invalid_json' };
  if (type === 'entity.too.large') return { status: 413, code: 'payload_too_large' };
  return null;
}
