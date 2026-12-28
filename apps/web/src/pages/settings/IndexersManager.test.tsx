import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { IndexersManager } from './IndexersManager';
import { AuthProvider } from '../../lib/auth';
import { api } from '../../lib/api';
import type { UserDto } from '@mediarr/shared';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      indexers: vi.fn(),
      indexerDefinitions: vi.fn(),
      createIndexer: vi.fn(),
    },
  };
});

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-18T00:00:00.000Z',
};

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
  vi.mocked(api.indexers).mockResolvedValue([]);
  vi.mocked(api.indexerDefinitions).mockResolvedValue([]);
});

describe('IndexersManager (#303)', () => {
  it('saves an RSS indexer despite invalid text left in the hidden categories field', async () => {
    // The request is what matters here; the save itself can stay pending.
    vi.mocked(api.createIndexer).mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <IndexersManager />
        </AuthProvider>
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole('button', { name: 'Add indexer' }));
    await user.type(screen.getByLabelText('Name'), 'Feed');
    await user.type(screen.getByLabelText(/^Categories/), 'not a number');
    await user.selectOptions(screen.getByLabelText('Protocol'), 'rss');
    await user.type(screen.getByLabelText('Feed URL'), 'https://tracker.example.org/rss');
    // The dialog's submit for a new indexer carries the same name; the
    // section's open button is unmounted while the dialog is up.
    await user.click(screen.getByRole('button', { name: 'Add indexer' }));

    await waitFor(() =>
      expect(api.createIndexer).toHaveBeenCalledWith({
        name: 'Feed',
        protocol: 'rss',
        baseUrl: 'https://tracker.example.org/rss',
        categories: [],
        enabled: true,
      }),
    );
  });
});
