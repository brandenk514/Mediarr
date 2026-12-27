import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { searchRoute } from './routes.js';

const ANSWER = { results: [], truncated: true };

async function get(query: Record<string, unknown>, search = vi.fn(async () => ANSWER)) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn();
  await searchRoute({ search })({ query } as unknown as Request, res as unknown as Response, next);
  return { search, res, next };
}

describe('GET /search (#588)', () => {
  it('searches for the trimmed text', async () => {
    const { search, res } = await get({ q: ' dune ' });
    expect(search).toHaveBeenCalledWith('dune');
    expect(res.json).toHaveBeenCalledWith(ANSWER);
  });

  it.each([{}, { q: '  ' }])('finds nothing without text', async (query) => {
    const { search, res } = await get(query);
    expect(search).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ results: [], truncated: false });
  });

  it.each([{ q: 'x'.repeat(201) }, { q: ['a', 'b'] }, { q: 'a\0' }])(
    'refuses text the database cannot take',
    async (query) => {
      const { search, res } = await get(query);
      expect(search).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
    },
  );

  it('passes a failure on', async () => {
    const error = new Error('down');
    const { next } = await get({ q: 'dune' }, vi.fn(async () => Promise.reject(error)));
    expect(next).toHaveBeenCalledWith(error);
  });
});
