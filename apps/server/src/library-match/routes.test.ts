import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import { libraryMatchRoutes } from './routes.js';
import type { LibraryMatchService } from './service.js';

let server: Server | undefined;
afterEach(() => server?.close());

async function post(match: LibraryMatchService['match'], body: unknown) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { userId: 'u', role: 'admin' } as never;
    next();
  });
  app.use(libraryMatchRoutes({ match } as LibraryMatchService));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server!.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${port}/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

it('asks first about missing titles, unless it is told not to', async () => {
  const match = vi.fn<LibraryMatchService['match']>(async () => ({
    step: 'review',
    matchedAt: '2027-01-01T00:00:00.000Z',
    result: { modules: [] },
  }));
  expect((await post(match, {})).status).toBe(200);
  expect(match).toHaveBeenLastCalledWith({ acceptMissing: false, acceptNothingFound: false });
  server?.close();
  expect((await post(match, { acceptMissing: true })).status).toBe(200);
  expect(match).toHaveBeenLastCalledWith({ acceptMissing: true, acceptNothingFound: false });
  server?.close();
  expect((await post(match, { acceptMissing: 'yes' })).status).toBe(400);
});
