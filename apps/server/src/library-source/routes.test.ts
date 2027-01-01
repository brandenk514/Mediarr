import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import { onlyWithMediaServer } from './routes.js';

let server: Server | undefined;
afterEach(() => server?.close());

it.each([
  ['media_server', 'GET', 200],
  ['media_server', 'POST', 200],
  ['folders', 'GET', 200],
  ['folders', 'POST', 409],
  ['folders', 'DELETE', 409],
] as const)('with %s, %s on a media server answers %i', async (source, method, status) => {
  const reached = vi.fn((_req, res) => void res.json({}));
  const store = { get: async () => ({ source, switchedAt: null, searchesPaused: false }) };
  const app = express().use('/media-servers', onlyWithMediaServer(store), reached);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server!.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/media-servers`, { method });
  expect(response.status).toBe(status);
  expect(reached).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
});
