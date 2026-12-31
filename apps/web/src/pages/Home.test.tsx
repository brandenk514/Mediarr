import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { HomeResponseDto, HomeTitleDto, UserDto } from '@mediarr/shared';
import Home from './Home';
import { api } from '../lib/api';
import { AuthProvider } from '../lib/auth';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, api: { home: vi.fn(), me: vi.fn() } };
});

function title(kind: HomeTitleDto['kind'], name: string, more: Partial<HomeTitleDto> = {}) {
  return {
    kind, id: `${kind}-1`, tmdbId: null, title: name, year: null, creator: null,
    artworkUrl: null, posterUrl: null, ...more,
  };
}

const HOME: HomeResponseDto = {
  featured: {
    kind: 'movie', id: 'movie-1', tmdbId: null, title: 'Metropolis', overview: 'A city and its workers.',
    year: 1927, seasons: null, resolution: '2160p', artworkUrl: '/wide.jpg', play: null,
  },
  continue: { failed: false, items: [] },
  rows: [
    { id: 'recent-series', failed: false, items: [title('series', 'Sherlock Holmes', { year: 1954 })] },
    { id: 'recent-movies', failed: false, items: [title('movie', 'Metropolis', { year: 1927 })] },
    { id: 'recent-albums', failed: false, items: [title('album', 'The Planets', { creator: 'Gustav Holst' })] },
    { id: 'recent-books', failed: false, items: [title('book', 'Dracula', { creator: 'Bram Stoker' })] },
  ],
  needsMediaFolder: false,
};

const EMPTY: HomeResponseDto = {
  featured: null, continue: { failed: false, items: [] }, rows: [], needsMediaFolder: false,
};

function renderHome(role: UserDto['role'] = 'user') {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role, createdAt: '2026-01-01T00:00:00.000Z' },
  });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter>
          <Home />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.home).mockReset();
});

describe('Home (issue #587)', () => {
  it('features a title with its facts and a way to more', async () => {
    vi.mocked(api.home).mockResolvedValue(HOME);
    renderHome();
    expect(await screen.findByRole('heading', { level: 1, name: 'Metropolis' })).toBeVisible();
    expect(screen.getByText('A city and its workers.')).toBeVisible();
    expect(screen.getByText('1927 movie · 2160p')).toBeVisible();
    expect(screen.getByRole('link', { name: 'More info' })).toHaveAttribute('href', '/movies/movie-1');
  });

  it('counts the seasons of a featured series', async () => {
    vi.mocked(api.home).mockResolvedValue({
      ...HOME,
      featured: {
        kind: 'series', id: 's', tmdbId: null, title: 'Sherlock Holmes', overview: null,
        year: null, seasons: 1, resolution: null, artworkUrl: '/wide.jpg', play: null,
      },
    });
    renderHome();
    expect(await screen.findByText('Series · 1 season')).toBeVisible();
  });

  it('shows the rows in the order they come in, each tile leading to its title', async () => {
    vi.mocked(api.home).mockResolvedValue(HOME);
    renderHome();
    await screen.findByRole('region', { name: 'Recently added series' });
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Recently added series',
      'Recently added movies',
      'Recently added albums',
      'Recently added books',
    ]);
    const tile = (row: string) =>
      within(screen.getByRole('region', { name: row })).getByRole('link');
    expect(tile('Recently added series')).toHaveAttribute('href', '/tv/series/series-1');
    expect(tile('Recently added movies')).toHaveAttribute('href', '/movies/movie-1');
    expect(tile('Recently added albums')).toHaveAttribute('href', '/music/albums/album-1');
    expect(tile('Recently added books')).toHaveAttribute('href', '/books/books/book-1');
    expect(tile('Recently added series')).toHaveAccessibleName('Sherlock Holmes Series 1954');
    expect(tile('Recently added albums')).toHaveAccessibleName('The Planets Album Gustav Holst');
  });

  it('keeps a page heading when there is nothing to feature', async () => {
    vi.mocked(api.home).mockResolvedValue({ ...HOME, featured: null });
    renderHome();
    await screen.findByRole('region', { name: 'Recently added series' });
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'More info' })).toBeNull();
  });

  it('shows the other rows when one failed, and can try again', async () => {
    vi.mocked(api.home).mockResolvedValueOnce({
      ...HOME,
      rows: [{ id: 'recent-series', failed: true, items: [] }, ...HOME.rows.slice(1)],
    });
    renderHome();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load the recently added series.',
    );
    expect(screen.getByRole('region', { name: 'Recently added movies' })).toBeVisible();

    vi.mocked(api.home).mockResolvedValue(HOME);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: 'Recently added series' })).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('can try again when the whole page failed', async () => {
    vi.mocked(api.home).mockRejectedValueOnce(new Error('network down'));
    renderHome();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load Home.');
    vi.mocked(api.home).mockResolvedValue(HOME);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Metropolis' })).toBeVisible();
  });

  it('sends an admin without a media folder to Settings', async () => {
    vi.mocked(api.home).mockResolvedValue({ ...EMPTY, needsMediaFolder: true });
    renderHome('admin');
    expect(await screen.findByRole('link', { name: 'Add a media folder' })).toHaveAttribute(
      'href',
      '/settings/infrastructure',
    );
    expect(
      screen.getByRole('heading', { level: 1, name: 'Show Mediarr where your media is' }),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Add people' })).toHaveAttribute(
      'href',
      '/settings/users',
    );
  });

  it('shows an admin the media folders while nothing was found in them', async () => {
    vi.mocked(api.home).mockResolvedValue(EMPTY);
    renderHome('admin');
    expect(await screen.findByRole('link', { name: 'Show media folders' })).toBeVisible();
  });

  it('tells everyone else that the library is still empty', async () => {
    vi.mocked(api.home).mockResolvedValue(EMPTY);
    renderHome();
    expect(await screen.findByText(/^The library is still empty\./)).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
