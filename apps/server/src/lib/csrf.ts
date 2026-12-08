import type { RequestHandler } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Pure origin-check logic, extracted so it is unit-testable without Express.
 *
 * - Missing Origin: allowed. Every modern browser sends Origin on
 *   cross-site state-changing requests; its absence means a non-browser
 *   client (curl, service-to-service).
 * - Origin present: must match the request's Host header exactly
 *   (scheme-agnostic, port-sensitive). Anything else is rejected.
 *
 * Defense in depth alongside `sameSite=lax` session cookies (which already
 * stop browsers from sending the cookie on cross-site POSTs).
 */
export function isSameOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
): boolean {
  if (originHeader === undefined) return true;
  if (hostHeader === undefined) return false;
  try {
    return new URL(originHeader).host === hostHeader;
  } catch {
    return false;
  }
}

export function originGuard(): RequestHandler {
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }
    if (!isSameOrigin(req.get('origin'), req.get('host'))) {
      res.status(403).json({ error: 'cross_origin_rejected' });
      return;
    }
    next();
  };
}