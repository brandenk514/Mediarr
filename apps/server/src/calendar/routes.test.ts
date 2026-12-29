import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { RequestHandler } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { CalendarItemDto } from '@mediarr/shared';
import { createCalendarHandler, type CalendarRouteDeps } from './routes.js';

const servers: Server[] = [];

async function mount(deps: Partial<CalendarRouteDeps> = {}): Promise<string> {
  const buildItems =
    deps.buildItems ??
    (vi.fn(async () => [
      {
        mediaType: 'tv',
        id: 'ep-1',
        title: 'The Empty House',
        date: '2027-01-01',
        status: 'not_out_yet',
        seriesTitle: 'Sherlock Holmes',
        seriesId: null,
        seriesPosterUrl: null,
        seriesBackdropUrl: null,
        seasonNumber: 1,
        episodeNumber: '10',
        stillUrl: null,
        posterUrl: null,
        releaseDateType: null,
        artistName: null,
        bookId: null,
        authorName: null,
      } satisfies CalendarItemDto,
    ]));
  const app = express();
  app.get('/calendar', createCalendarHandler({ buildItems }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

describe('GET /calendar (#596)', () => {
  it('answers the window echo and the composed list', async () => {
    const url = await mount();
    const res = await fetch(`${url}/calendar?start=2026-12-20&end=2027-01-16`);

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      start: string;
      end: string;
      items: Array<{ mediaType: string }>;
    };
    expect(body.start).toBe(new Date('2026-12-20T00:00:00.000Z').toISOString());
    expect(body.end).toBe(new Date('2027-01-16T23:59:59.999Z').toISOString());
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.mediaType).toBe('tv');
  });

  it('passes a narrowed media type to the service', async () => {
    const buildItems = vi.fn(async () => []);
    const url = await mount({ buildItems });
    const res = await fetch(`${url}/calendar?start=2026-12-20&end=2027-01-16&mediaType=music`);

    expect(res.status).toBe(200);
    expect(buildItems).toHaveBeenCalledWith(
      expect.objectContaining({ mediaType: 'music' }),
    );
  });

  it('answers 400 invalid_window for missing or unparseable bounds', async () => {
    const url = await mount();
    for (const query of ['', '?start=2026-12-20', '?end=2027-01-16', '?start=nonsense&end=2027-01-16']) {
      const res = await fetch(`${url}/calendar${query}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_window' });
    }
  });

  it('answers 400 window_order for an inverted window', async () => {
    const url = await mount();
    const res = await fetch(`${url}/calendar?start=2027-01-16&end=2026-12-20`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'window_order' });
  });

  it('answers 400 window_too_large past the year-plus-leap-day bound', async () => {
    const url = await mount();
    const res = await fetch(`${url}/calendar?start=2026-01-01&end=2027-01-02`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'window_too_large' });
  });

  it('answers 400 invalid_media_type for a type the calendar does not list', async () => {
    const url = await mount();
    const res = await fetch(`${url}/calendar?start=2026-12-20&end=2027-01-16&mediaType=games`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_media_type' });
  });

  it('lets a service failure reach the error handler', async () => {
    const app = express();
    const failing: RequestHandler = createCalendarHandler({
      buildItems: async () => {
        throw new Error('postgres down');
      },
    });
    app.get('/calendar', failing);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    servers.push(server);

    const res = await fetch(`http://127.0.0.1:${port}/calendar?start=2026-12-20&end=2027-01-16`);
    expect(res.status).toBe(500);
  });
});