import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { MovieDto, MovieLibraryItemDto, UserDto } from '@mediarr/shared';
import Movies from './Movies';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';

/** The movie library and its Wanted view (issue #593); list-paging.test.tsx has search and paging. */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(), wantedGets: vi.fn(), getWanted: vi.fn(), getAllWanted: vi.fn(),
      movieLibrary: vi.fn(), movieMissing: vi.fn(), movieWanted: vi.fn() },
  };
});

function movieItem(overrides: Partial<MovieLibraryItemDto> = {}): MovieLibraryItemDto {
  return {
    id: 'movie-1',
    title: 'The Matrix',
    tmdbId: 603,
    year: 1999,
    posterUrl: null,
    backdropUrl: null,
    backdropUrlLarge: null,
    monitored: true,
    qualityProfileId: null,
    qualityProfileName: null,
    filePath: '/movies/The Matrix (1999).mkv',
    released: true,
    quality: null,
    ...overrides,
  };
}

function movieDto(overrides: Partial<MovieDto> = {}): MovieDto {
  return {
    id: 'movie-9',
    tmdbId: 603,
    title: 'The Matrix',
    sortTitle: null,
    overview: null,
    posterUrl: null,
    backdropUrl: null,
    backdropUrlLarge: null,
    year: 1999,
    theatricalReleaseDate: null,
    digitalReleaseDate: null,
    physicalReleaseDate: null,
    // Year-only movie (#519): released once 1999 is over — long ago.
    released: true,
    monitored: true,
    path: null,
    qualityProfileId: null,
    mediaItemId: null,
    filePath: null,
    quality: null,
    createdAt: '2026-12-13T00:00:00.000Z',
    ...overrides,
  };
}

function renderMovies(role: UserDto['role'] = 'user', url = '/') {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role, createdAt: '2026-01-01T00:00:00.000Z' },
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter initialEntries={[url]}>
          <Movies />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const showLibrary = (...movies: MovieLibraryItemDto[]) =>
  vi.mocked(api.movieLibrary).mockResolvedValue({ movies, total: movies.length });
const tile = (name: RegExp) => screen.findByRole('link', { name });

beforeEach(() => {
  vi.resetAllMocks();
  showLibrary();
  vi.mocked(api.wantedGets).mockResolvedValue({ items: [] });
  vi.mocked(api.movieMissing).mockResolvedValue({ movies: [], total: 0 });
  vi.mocked(api.movieWanted).mockResolvedValue({
    missing: [], missingTotal: 0, upgradeCandidates: [], upgradeCandidatesTotal: 0,
  });
});

describe('the movie library', () => {
  it.each([
    ['its year and quality', { quality: { resolution: '1080p', source: 'bluray', gradedFrom: 'filename' } }, '1999 · 1080p · bluray'],
    ['only what is known', { year: null, monitored: false }, 'Not monitored'],
    ['that the file is missing', { filePath: null }, '1999 · No file yet'],
    ['that it is not out yet', { filePath: null, released: false }, '1999 · Not released yet'],
    ['that it needs a match', { tmdbId: null }, '1999 · Needs identify'],
  ] satisfies [string, Partial<MovieLibraryItemDto>, string][])('says %s', async (_name, overrides, caption) => {
    showLibrary(movieItem(overrides));
    renderMovies();
    expect(await screen.findByText(caption)).toBeInTheDocument();
  });

  it('shows the wide artwork, or the poster without it', async () => {
    showLibrary(
      movieItem({ backdropUrl: '/wide.jpg', posterUrl: '/poster.jpg' }),
      movieItem({ id: 'movie-2', title: 'Inception', posterUrl: '/inception.jpg' }),
    );
    renderMovies();
    const sources = async (name: RegExp) =>
      [...(await tile(name)).querySelectorAll('img')].map((img) => img.getAttribute('src'));
    expect(await sources(/The Matrix/)).toEqual(['/wide.jpg']);
    expect(new Set(await sources(/Inception/))).toEqual(new Set(['/inception.jpg']));
  });

  it('opens a movie, and for an admin the match of one that has none', async () => {
    showLibrary(movieItem(), movieItem({ id: 'movie-2', title: 'Inception', tmdbId: null }));
    renderMovies('admin');
    await waitFor(async () =>
      expect(await tile(/Inception/)).toHaveAttribute('href', '/movies/movie-2?identify'),
    );
    expect(await tile(/The Matrix/)).toHaveAttribute('href', '/movies/movie-1');
  });

  it('does not send anyone else to the match', async () => {
    showLibrary(movieItem({ tmdbId: null }));
    renderMovies();
    expect(await tile(/The Matrix/)).toHaveAttribute('href', '/movies/movie-1');
  });

  it('says that it is empty', async () => {
    renderMovies();
    expect(await screen.findByText('No movies tracked yet.')).toBeInTheDocument();
  });

  it('announces a load failure (#391)', async () => {
    vi.mocked(api.movieLibrary).mockRejectedValue(new Error('offline'));
    renderMovies();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your movies.');
  });
});

describe('wanted movies', () => {
  const section = async (name: string) =>
    within((await screen.findByRole('heading', { name })).closest('section')!);

  it('lists the missing ones and the better versions, each with its count', async () => {
    vi.mocked(api.movieMissing).mockResolvedValue({
      movies: [movieDto({ title: 'Oppenheimer', year: 2023 })], total: 1,
    });
    const candidate = {
      ...movieDto({ id: 'movie-8', title: 'Interstellar', year: 2014, quality: { resolution: '720p', source: 'web', gradedFrom: 'filename' } }),
      preferredQuality: { resolution: '1080p' as const, source: 'web' as const },
    };
    vi.mocked(api.movieWanted).mockResolvedValue({
      missing: [], missingTotal: 1, upgradeCandidatesTotal: 2,
      upgradeCandidates: [candidate, { ...candidate, id: 'movie-7', title: 'Undated', year: null }],
    });
    const user = renderMovies();
    await user.click(await screen.findByRole('button', { name: 'Wanted' }));

    const missing = await section('Missing, 1');
    expect(missing.getByRole('link', { name: 'Oppenheimer' })).toHaveAttribute('href', '/movies/movie-9');
    expect(missing.getByText('2023')).toBeInTheDocument();
    const upgrades = await section('Better version available, 2');
    expect(upgrades.getByRole('link', { name: 'Interstellar' })).toHaveAttribute('href', '/movies/movie-8');
    expect(upgrades.getByText('2014. You have 720p · web, your profile prefers 1080p · web.')).toBeInTheDocument();
    expect(upgrades.getByText('You have 720p · web, your profile prefers 1080p · web.')).toBeInTheDocument();
  });

  it('says when nothing is wanted', async () => {
    renderMovies('user', '/?view=wanted');
    expect(await (await section('Missing')).findByText(/^Nothing is missing/)).toBeInTheDocument();
    expect(await (await section('Better version available')).findByText(/^Nothing to upgrade/)).toBeInTheDocument();
  });

  it('keeps one list when the other fails', async () => {
    vi.mocked(api.movieWanted).mockRejectedValue(new Error('offline'));
    renderMovies('user', '/?view=wanted');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the movies with a better version.');
    expect(await screen.findByText(/^Nothing is missing/)).toBeInTheDocument();
  });
});

describe('getting wanted movies (#595)', () => {
  const button = (name: string) => screen.findByRole('button', { name });
  beforeEach(() => {
    vi.mocked(api.movieMissing).mockResolvedValue({
      movies: [movieDto({ title: 'Oppenheimer' }), movieDto({ id: 'movie-10', title: 'Barbie' })],
      total: 12,
    });
    vi.mocked(api.movieWanted).mockResolvedValue({
      missing: [], missingTotal: 0, upgradeCandidatesTotal: 1,
      upgradeCandidates: [{
        ...movieDto({ id: 'movie-8', title: 'Interstellar' }),
        preferredQuality: { resolution: '1080p', source: 'web' },
      }],
    });
  });

  it('looks for a missing one or a better file', async () => {
    vi.mocked(api.getWanted).mockImplementation(async (_module, id) => ({
      id, state: 'searching', reason: null,
    }));
    const user = renderMovies('admin', '/?view=wanted');
    await user.click(await button('Get Oppenheimer'));
    expect(api.getWanted).toHaveBeenCalledWith('movies', 'movie-9', { upgrade: false });
    expect(await button('Looking for a release: Oppenheimer')).toHaveAttribute('aria-disabled', 'true');
    expect(await button('Get Barbie')).toBeEnabled();
    await user.click(await button('Upgrade Interstellar'));
    expect(api.getWanted).toHaveBeenLastCalledWith('movies', 'movie-8', { upgrade: true });
  });

  it('says what became of each', async () => {
    vi.mocked(api.wantedGets).mockResolvedValue({
      items: [
        { id: 'movie-9', state: 'grabbed', reason: null },
        { id: 'movie-10', state: 'failed', reason: 'nothing_found' },
      ],
    });
    renderMovies('admin', '/?view=wanted');
    expect(await button('On its way: Oppenheimer')).toHaveAttribute('aria-disabled', 'true');
    expect(await screen.findByText('Nothing suitable found.')).toBeInTheDocument();
    // It can be tried again.
    expect(await button('Get Barbie')).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('says why it could not start', async () => {
    vi.mocked(api.getWanted).mockRejectedValue(new ApiError(409, { error: 'no_indexer' }));
    const user = renderMovies('admin', '/?view=wanted');
    await user.click(await button('Get Oppenheimer'));
    expect(await screen.findByRole('alert')).toHaveTextContent('There are no indexers to search.');
  });

  it('gets all that the search finds, once', async () => {
    vi.mocked(api.getAllWanted).mockResolvedValue({ queued: 12 });
    const user = renderMovies('admin', '/?view=wanted&q=bar');
    await user.click(await button('Get all 12'));
    expect(api.getAllWanted).toHaveBeenCalledWith('movies', { q: 'bar' });
    expect(await screen.findByText(/^Mediarr is looking for 12 titles\./)).toBeInTheDocument();
    await user.click(await button('Looking for releases'));
    expect(api.getAllWanted).toHaveBeenCalledTimes(1);
  });

  it('is for admins only', async () => {
    renderMovies('user', '/?view=wanted');
    expect(await screen.findByRole('link', { name: 'Oppenheimer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Get|Upgrade)/ })).not.toBeInTheDocument();
    expect(api.wantedGets).not.toHaveBeenCalled();
  });
});
