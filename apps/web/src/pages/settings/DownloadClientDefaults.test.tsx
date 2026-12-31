import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DownloadAcquisitionDefaults } from '@mediarr/shared';
import { DownloadClientDefaults } from './DownloadClientDefaults';

vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }));

const CLIENT_ID = '3f0c8a52-6d1e-4b7a-9c35-2e8f7a1b4d60';

const DEFAULTS: DownloadAcquisitionDefaults = {
  defaultClients: { tv: null, movies: null, music: null, books: null, audiobooks: CLIENT_ID },
  categories: { tv: 'tv', movies: 'movies', music: 'music', books: 'books', audiobooks: 'audiobooks' },
};

it('leaves audiobooks out of the form and of what it saves', async () => {
  const user = userEvent.setup();
  const saved: unknown[] = [];
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (init?.method !== undefined && init.method !== 'GET') {
      saved.push(JSON.parse(init.body as string));
    }
    return Response.json(path.endsWith('defaults') ? DEFAULTS : []);
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DownloadClientDefaults />
    </QueryClientProvider>,
  );
  expect(await screen.findByText('Books')).toBeVisible();
  expect(screen.queryByText('Audiobooks')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save defaults' }));
  // The server keeps what the request does not name.
  await vi.waitFor(() =>
    expect(saved).toEqual([
      {
        defaultClients: { tv: null, movies: null, music: null, books: null },
        categories: { tv: 'tv', movies: 'movies', music: 'music', books: 'books' },
      },
    ]),
  );
  vi.unstubAllGlobals();
});
