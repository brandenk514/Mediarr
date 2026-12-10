import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { SESSION_COOKIE } from '@mediarr/shared';
import type { SessionStore } from './sessions.js';
import { requireAdmin, requireAuth } from './middleware.js';

function createFakeSessionStore(sessionJson?: string): SessionStore & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>();
  if (sessionJson !== undefined) {
    data.set('session:token-1', sessionJson);
  }
  return {
    data,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async del(key) {
      data.delete(key);
    },
  };
}

function callRequireAuth(store: SessionStore, cookie?: string) {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  const req = {
    cookies: cookie === undefined ? undefined : { [SESSION_COOKIE]: cookie },
  } as unknown as Request;
  const next = vi.fn();
  // The express RequestHandler type doesn't model the async return precisely;
  // requireAuth is an async handler in practice.
  const handler = requireAuth(store) as unknown as (
    req: Request,
    res: Response,
    next: (err?: unknown) => void,
  ) => Promise<void>;
  return {
    next,
    req,
    result: handler(req, res as unknown as Response, next).then(() => ({ res, next })),
  };
}

function callRequireAdmin(session?: { role: 'admin' | 'user' }) {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  const next = vi.fn();
  requireAdmin({ session } as unknown as Request, res as unknown as Response, next);
  return { res, next };
}

describe('requireAdmin', () => {
  it('lets admins through', () => {
    const { res, next } = callRequireAdmin({ role: 'admin' });
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(0);
  });

  it('rejects non-admin users with 403', () => {
    const { res, next } = callRequireAdmin({ role: 'user' });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'forbidden' });
  });

  it('rejects requests without a session with 403', () => {
    const { res, next } = callRequireAdmin(undefined);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'forbidden' });
  });
});

describe('requireAuth epoch check', () => {
  const sessionJson = JSON.stringify({
    userId: 'user-1',
    username: 'admin',
    role: 'admin',
    epoch: '0',
    createdAt: '2026-12-10T00:00:00Z',
  });

  it('lets a session with the current epoch through', async () => {
    const store = createFakeSessionStore(sessionJson);
    const { req, next, result } = callRequireAuth(store, 'token-1');
    const { res } = await result;
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(0);
    expect(req.session).toMatchObject({ userId: 'user-1', role: 'admin' });
  });

  it('rejects a session stamped under a stale epoch with 401', async () => {
    const store = createFakeSessionStore(sessionJson);
    // A bump (password change, role change, delete) invalidates old sessions.
    store.data.set('auth-epoch:user-1', '999');
    const { next, result } = callRequireAuth(store, 'token-1');
    const { res } = await result;
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'unauthenticated' });
  });

  it('rejects requests without a session cookie with 401', async () => {
    const store = createFakeSessionStore();
    const { next, result } = callRequireAuth(store);
    const { res } = await result;
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
});