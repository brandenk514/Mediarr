import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { requireAdmin } from './middleware.js';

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