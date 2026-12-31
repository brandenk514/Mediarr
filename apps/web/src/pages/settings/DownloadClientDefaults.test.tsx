import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DownloadAcquisitionDefaults } from '@mediarr/shared';
import { DownloadClientDefaults } from './DownloadClientDefaults';

vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }));

const DEFAULTS: DownloadAcquisitionDefaults = {
  defaultClients: { tv: null, movies: null, music: null, books: null, audiobooks: 'c1' },
  categories: { tv: 'tv', movies: 'movies', music: 'music', books: 'books', audiobooks: 'spoken' },
};

it('leaves audiobooks out, and keeps what is stored for them', async () => {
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
  await vi.waitFor(() => expect(saved).toEqual([DEFAULTS]));
  vi.unstubAllGlobals();
});
