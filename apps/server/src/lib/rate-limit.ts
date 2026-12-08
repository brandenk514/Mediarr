import { rateLimit } from 'express-rate-limit';
import type { Request } from 'express';
import type { ServerConfig } from '../config.js';

/**
 * Login throttling: two independent fixed-window limiters —
 * - per client IP: stops flooding
 * - per targeted username: stops distributed guessing against one account
 *
 * express-rate-limit is used instead of hand-rolled counters: it is the
 * battle-tested standard for Express. The default MemoryStore is sufficient
 * for single-instance self-hosted deployments (counters reset on restart).
 */
export function createLoginRateLimiters(config: ServerConfig) {
  const shared = {
    windowMs: config.loginRateLimitWindowSeconds * 1000,
    limit: config.loginRateLimitMax,
    legacyHeaders: false,
    handler: (_req: Request, res: import('express').Response) => {
      res.status(429).json({ error: 'rate_limited' });
    },
  };

  const perIp = rateLimit({ ...shared, standardHeaders: true });

  const perUsername = rateLimit({
    ...shared,
    standardHeaders: false,
    keyGenerator: (req) => loginUserKey(req),
  });

  return { perIp, perUsername };
}

/** Normalized username a login attempt targets, for the per-account limiter. */
export function loginUserKey(req: Request): string {
  const body = req.body as { username?: unknown } | undefined;
  const username = typeof body?.username === 'string' ? body.username : 'unknown';
  return username.slice(0, 64).toLowerCase();
}