import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import Shell from './Shell';
import { api } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type { UserDto } from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { me: vi.fn(), moduleVisibility: vi.fn() },
  };
});

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-18T00:00:00.000Z',
};

function renderShell() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter>
          <Shell />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
  vi.mocked(api.moduleVisibility).mockReset();
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
});

describe('Shell navigation', () => {
  it('renders the full nav by default', async () => {
    renderShell();

    expect(await screen.findByRole('link', { name: 'Home' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'TV' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Movies' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Music' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Books' })).toBeInTheDocument();
    // The games stub is gone from the nav until M15 lands the real module (#213).
    expect(screen.queryByRole('link', { name: 'Games' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings' })).toBeInTheDocument();
  });

  it('drops hidden modules from the nav (#166)', async () => {
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['books', 'music'] });
    renderShell();

    // The full nav renders while the visibility list loads (so the sidebar
    // never flashes empty), so poll for the hidden entries to drop out
    // before asserting the survivors.
    await vi.waitFor(() => {
      expect(screen.queryByRole('link', { name: 'Books' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Music' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: 'Home' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'TV' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Movies' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings' })).toBeInTheDocument();
  });
});

// Which of the two layouts shows is CSS, which jsdom does not apply: these
// cover the menu's behaviour, not its breakpoint.
describe('Shell menu on narrow screens (#394)', () => {
  async function openMenu() {
    const user = userEvent.setup();
    renderShell();
    const button = await screen.findByRole('button', { name: 'Menu' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    button.focus();
    await user.keyboard('{Enter}');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    return { user, button };
  }

  it('opens from the keyboard onto its first link, with the page behind it inert', async () => {
    await openMenu();
    expect(screen.getByRole('link', { name: 'Home' })).toHaveFocus();
    expect(document.querySelector('main')).toHaveAttribute('inert');
  });

  it('closes on Escape and gives focus back to its button', async () => {
    const { user, button } = await openMenu();
    await user.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
    expect(document.querySelector('main')).not.toHaveAttribute('inert');
  });

  it('closes on navigation and gives focus back to its button', async () => {
    const { user, button } = await openMenu();
    await user.click(screen.getByRole('link', { name: 'Movies' }));
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Movies' })).toHaveAttribute('aria-current', 'page'),
    );
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
  });
});
