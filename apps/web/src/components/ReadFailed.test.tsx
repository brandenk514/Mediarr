import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import { api } from '../lib/api';

/** An old tab after an update: the code of the reader is no longer there (#440). */
vi.mock('../pages/Read', () => {
  throw new Error('Failed to fetch dynamically imported module');
});
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  api: {
    me: vi.fn(),
    moduleVisibility: vi.fn(),
    booksLibrary: vi.fn(),
  },
}));

beforeEach(() => {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
  });
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
  vi.mocked(api.booksLibrary).mockResolvedValue({ authors: [], total: 0 } as never);
});

it('leaves the app as it is when the reader does not load', async () => {
  // React reports the caught error on the console; keep the output quiet.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.history.pushState(null, '', '/books');
  const below = { pathname: '/books', search: '', hash: '', state: null, key: 'k' };
  window.history.pushState({ usr: { below }, key: 'r', idx: 1 }, '', '/read/b1');
  render(<App />);
  expect(await screen.findByRole('dialog', { name: 'The book does not open' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Reload page' })).toBeVisible();
  expect(screen.queryByText('Something went wrong')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Back' }));
  // The browser goes back a moment later; the page was there below all the time.
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByRole('heading', { name: 'Books' })).toBeVisible();
});
