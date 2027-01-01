import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import Shell from './Shell';
import { ToastProvider } from '../components/Toast';
import { api } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type { UserDto } from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { me: vi.fn(), moduleVisibility: vi.fn(), logout: vi.fn() },
  };
});

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-18T00:00:00.000Z',
};

function renderShell(path = '/') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <ToastProvider>
            <Shell />
          </ToastProvider>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
  vi.mocked(api.logout).mockReset();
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
    expect(screen.getByRole('link', { name: 'Calendar' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Statistics' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings' })).toBeInTheDocument();
  });

  it('drops hidden modules from the nav (#166)', async () => {
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['books', 'music'] });
    renderShell();

    // The full nav renders while the visibility list loads (so the bar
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

  it('drops the calendar only when no media type is left for it (#597)', async () => {
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['tv', 'movies', 'music', 'books'] });
    renderShell();
    await vi.waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Calendar' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('link', { name: 'Statistics' })).toBeInTheDocument();
  });
});

describe('Shell top bar', () => {
  it('marks the current page, also on the pages below it', async () => {
    renderShell('/movies/7');
    expect(await screen.findByRole('link', { name: 'Movies' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: 'Settings' })).not.toHaveAttribute('aria-current');
  });

  // That they are also visible at 375 px is CSS, which jsdom does not apply.
  // These hold because no entry is behind a menu button any more (#394).
  it('reaches every entry with the Tab key, starting with the skip link', async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole('link', { name: 'Home' });
    const names = [
      'Skip to content',
      'Mediarr home',
      'Home',
      'Discover',
      'TV',
      'Movies',
      'Music',
      'Books',
      'Calendar',
      'Statistics',
    ];
    for (const name of names) {
      await user.tab();
      expect(screen.getByRole('link', { name })).toHaveFocus();
    }
    await user.tab();
    expect(screen.getByRole('button', { name: 'Search' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: /^Account/ })).toHaveFocus();
  });

  it.each([
    ['Discover', '/discover'],
    ['TV', '/tv'],
    ['Movies', '/movies'],
    ['Music', '/music'],
    ['Books', '/books'],
    ['Statistics', '/stats'],
    ['Settings', '/settings'],
  ])('opens %s with a tap', async (name, path) => {
    const user = userEvent.setup();
    renderShell();
    const link = await screen.findByRole('link', { name });
    await user.pointer([{ keys: '[TouchA]', target: link }]);
    expect(link).toHaveAttribute('href', path);
    expect(link).toHaveAttribute('aria-current', 'page');
  });

  it('skips to the content', async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole('link', { name: 'Home' });
    await user.tab();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();
  });
});

describe('Shell account menu', () => {
  async function openMenu() {
    const user = userEvent.setup();
    renderShell();
    const button = await screen.findByRole('button', { name: 'Account, signed in as admin' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    button.focus();
    await user.keyboard('{Enter}');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    return { user, button };
  }

  it('says who is signed in and signs out from the keyboard', async () => {
    vi.mocked(api.logout).mockResolvedValue(undefined);
    const { user } = await openMenu();
    expect(screen.getByText('Signed in as admin')).toBeInTheDocument();
    await user.tab();
    expect(screen.getByRole('link', { name: 'Requests' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('link', { name: 'Watchlist' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('link', { name: 'Account settings' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Sign out' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(api.logout).toHaveBeenCalledOnce();
  });

  it('closes on Escape and gives focus back to its button', async () => {
    const { user, button } = await openMenu();
    await user.tab();
    await user.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
  });

  it('closes on Escape after a click on its text took the focus away', async () => {
    const { user, button } = await openMenu();
    await user.click(screen.getByText('Signed in as admin'));
    expect(document.body).toHaveFocus();
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
  });

  it('closes when a link in it is followed', async () => {
    const { user, button } = await openMenu();
    const link = screen.getByRole('link', { name: 'Account settings' });
    expect(link).toHaveAttribute('href', '/settings/users');
    await user.click(link);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
  });

  it('closes when the focus or a click goes elsewhere', async () => {
    const { user, button } = await openMenu();
    await user.tab({ shift: true });
    expect(button).toHaveAttribute('aria-expanded', 'false');

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('main'));
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('signing out', () => {
  it('says so when it did not work', async () => {
    vi.mocked(api.logout).mockRejectedValue(new Error('no network'));
    renderShell();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Account, signed in as admin/ }));
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    // Once to see and once to hear.
    expect(await screen.findAllByText('Signing out didn’t work. Try again.')).not.toHaveLength(0);
  });
});
