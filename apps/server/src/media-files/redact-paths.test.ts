import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { redactPaths, redactPathsForUsers } from './redact-paths.js';

const MOVIE = {
  title: 'Amélie',
  path: '/data/media/movies/Amélie (2001)',
  filePath: '/data/media/movies/Amélie (2001)/Amélie.mkv',
  collection: [
    { title: 'Missing', path: null, filePath: null },
    { title: 'Windows', path: 'D:\\Movies', filePath: 'D:\\Movies\\a.mkv' },
  ],
};
const REDACTED = {
  title: 'Amélie',
  path: null,
  filePath: 'Amélie.mkv',
  collection: [
    { title: 'Missing', path: null, filePath: null },
    { title: 'Windows', path: null, filePath: 'a.mkv' },
  ],
};

describe('redactPaths', () => {
  it('keeps the file name and whether there is a file, at any depth', () => {
    expect(redactPaths(MOVIE)).toEqual(REDACTED);
    expect(redactPaths([MOVIE])).toEqual([REDACTED]);
  });

  it('leaves everything else as it was', () => {
    const at = new Date();
    expect(redactPaths({ at, n: 1, ok: true, none: null })).toEqual({
      at,
      n: 1,
      ok: true,
      none: null,
    });
    expect(redactPaths('text')).toBe('text');
  });
});

describe('redactPathsForUsers', () => {
  let server: Server;
  afterAll(() => new Promise<void>((resolve) => void server.close(() => resolve())));

  it('shows paths to admins only', async () => {
    const app = express();
    app.use((req, _res, next) => {
      const role = req.get('x-role');
      if (role !== undefined) req.session = { role } as typeof req.session;
      next();
    });
    app.get('/movie', redactPathsForUsers, (_req, res) => void res.json(MOVIE));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/movie`;
    const as = async (role: string) => (await fetch(url, { headers: { 'x-role': role } })).json();

    expect(await as('admin')).toEqual(MOVIE);
    expect(await as('user')).toEqual(REDACTED);
    expect(await (await fetch(url)).json()).toEqual(REDACTED);
  });
});
