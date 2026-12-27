import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { ApiError, api } from './lib/api';
import type { MovieLibraryDetailDto } from '@mediarr/shared';

vi.mock('./lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/api')>();
  return { ...actual, api: {
      me: vi.fn(),
      moduleVisibility: vi.fn(),
      modules: vi.fn(),
      movieLibrary: vi.fn(),
      movieLibraryDetail: vi.fn(),
      movieGrabs: vi.fn(),
      movieQualityProfiles: vi.fn(),
    } };
});

beforeEach(() => {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'admin', role: 'admin', createdAt: '2026-12-09T00:00:00.000Z' },
  });
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
});

describe('App routing (#303)', () => {
  it('shows a not-found page with a way back for an unknown URL', async () => {
    window.history.pushState({}, '', '/no/such/page');
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to home' })).toHaveAttribute('href', '/');
  });
});

const MOVIE: MovieLibraryDetailDto = {
  id: 'movie-1',
  tmdbId: 438631,
  title: 'Dune',
  sortTitle: null,
  overview: null,
  posterUrl: null,
  backdropUrl: null,
  backdropUrlLarge: null,
  year: 2021,
  theatricalReleaseDate: null,
  digitalReleaseDate: null,
  physicalReleaseDate: null,
  // Year-only movie (#519): released once 2021 is over — long ago.
  released: true,
  monitored: true,
  path: null,
  qualityProfileId: null,
  mediaItemId: null,
  filePath: null,
  quality: null,
  createdAt: '2026-12-13T00:00:00.000Z',
  qualityProfileName: null,
  collectionId: null,
  collectionName: null,
  collectionMonitored: null,
};

describe('page titles (#393)', () => {
  beforeEach(() => {
    vi.mocked(api.modules).mockResolvedValue([]);
    vi.mocked(api.movieLibrary).mockResolvedValue({ movies: [], total: 0 });
    vi.mocked(api.movieGrabs).mockResolvedValue({ grabs: [] });
    vi.mocked(api.movieQualityProfiles).mockResolvedValue([]);
    document.title = 'The previous page';
  });

  it.each([
    ['/movies', 'Movies · Mediarr'],
    ['/no/such/page', 'Page not found · Mediarr'],
  ])('%s is titled "%s"', async (path, title) => {
    window.history.pushState({}, '', path);
    render(<App />);
    await waitFor(() => expect(document.title).toBe(title));
  });

  it('names a detail page after its item once that has loaded', async () => {
    let load: (movie: MovieLibraryDetailDto) => void = () => {};
    vi.mocked(api.movieLibraryDetail).mockReturnValue(
      new Promise((resolve) => {
        load = resolve;
      }),
    );
    window.history.pushState({}, '', '/movies/movie-1');
    render(<App />);
    await waitFor(() => expect(document.title).toBe('Movie · Mediarr'));

    load(MOVIE);
    await waitFor(() => expect(document.title).toBe('Dune · Mediarr'));
  });

  // Last: it signs the session the app caches out.
  it('names the sign-in page', async () => {
    vi.mocked(api.me).mockRejectedValue(new ApiError(401, null));
    window.history.pushState({}, '', '/movies');
    render(<App />);
    await waitFor(() => expect(document.title).toBe('Sign in · Mediarr'));
  });
});
