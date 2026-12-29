import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WantedGetError, type WantedGets } from './get.js';
import { wantedGetRoutes } from './routes.js';

/** app.access.test.ts checks that these are for admins only. */

const ID = '33333333-3333-4333-8333-333333333333';
const gets = {
  get: vi.fn<WantedGets['get']>(),
  getAll: vi.fn<WantedGets['getAll']>(),
  list: vi.fn<WantedGets['list']>(),
  run: vi.fn<WantedGets['run']>(),
};
let server: Server;

beforeEach(() => {
  vi.resetAllMocks();
  server = express().use(express.json()).use(wantedGetRoutes({ gets })).listen(0);
});
afterEach(() => void server.close());

async function send(method: string, path: string, body?: unknown) {
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as unknown };
}

describe('wanted get routes', () => {
  it('starts a search, for a missing title or a better file', async () => {
    const started = { id: ID, state: 'searching' as const, reason: null };
    gets.get.mockResolvedValue(started);
    expect(await send('POST', `/movies/gets/${ID}`)).toEqual({ status: 202, body: started });
    await send('POST', `/tv/gets/${ID}`, { upgrade: true });
    expect(gets.get.mock.calls).toEqual([['movies', ID, false], ['tv', ID, true]]);
  });

  it('asks for a list, as searched, or for one series', async () => {
    gets.getAll.mockResolvedValue(4);
    expect(await send('POST', '/tv/gets', { seriesId: ID })).toEqual({
      status: 202, body: { queued: 4 },
    });
    await send('POST', '/music/gets', { q: ' holst ' });
    expect(gets.getAll.mock.calls).toEqual([['tv', { seriesId: ID }], ['music', { q: 'holst' }]]);
  });

  it('lists where the titles stand', async () => {
    const items = [{ id: ID, state: 'failed' as const, reason: 'nothing_found' as const }];
    gets.list.mockResolvedValue(items);
    expect(await send('GET', '/books/gets')).toEqual({ status: 200, body: { items } });
  });

  it('passes on why it cannot start', async () => {
    gets.get.mockRejectedValue(new WantedGetError(409, 'no_indexer'));
    expect(await send('POST', `/movies/gets/${ID}`)).toEqual({
      status: 409, body: { error: 'no_indexer' },
    });
  });

  it.each([
    ['another module', 'POST', `/games/gets/${ID}`, {}],
    ['a bad id', 'POST', '/movies/gets/1', {}],
    ['a bad flag', 'POST', `/movies/gets/${ID}`, { upgrade: 'yes' }],
    // It would otherwise ask for every movie.
    ['a series of movies', 'POST', '/movies/gets', { seriesId: ID }],
    ['a list of another module', 'GET', '/games/gets', undefined],
  ])('refuses %s', async (_name, method, path, body) => {
    expect((await send(method, path, body)).status).toBe(400);
    expect(gets.get).not.toHaveBeenCalled();
    expect(gets.getAll).not.toHaveBeenCalled();
  });
});
