import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { artworkRoutes } from './routes.js';

it('looks for lost covers once an hour, however many are asked for (#644)', async () => {
  let time = 0;
  const onLost = vi.fn(async () => undefined);
  const app = express().use(
    artworkRoutes({
      store: { version: async () => '0123456789abcdef' },
      cache: { read: async () => null },
      onLost,
      now: () => time,
    }),
  );
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const ask = async () => {
      const answer = await fetch(`http://127.0.0.1:${String(port)}/album/${randomUUID()}/cover`);
      expect(answer.status).toBe(404);
    };
    await ask();
    await ask();
    expect(onLost).toHaveBeenCalledOnce();
    time += 60 * 60 * 1000;
    await ask();
    expect(onLost).toHaveBeenCalledTimes(2);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
