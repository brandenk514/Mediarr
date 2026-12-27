import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type {
  TvCalendarEpisodeDto,
  TvCalendarResponse,
  TvSeriesListItemDto,
  UserDto,
} from '@mediarr/shared';
import Tv from './Tv';
import { api } from '../lib/api';
import { AuthProvider } from '../lib/auth';

/** The series library, its Wanted view (issue #593) and the calendar (#104). */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { me: vi.fn(), tvCalendar: vi.fn(), tvMissing: vi.fn(), tvSeries: vi.fn(), tvWanted: vi.fn() },
  };
});

function episode(overrides: Partial<TvCalendarEpisodeDto> = {}): TvCalendarEpisodeDto {
  return {
    episodeId: 'ep-1',
    seriesId: 'series-1',
    seriesTitle: 'Dexter: Resurrection',
    seasonNumber: 2,
    episodeNumber: '7',
    title: 'Game On',
    airDate: '2026-12-13T00:00:00.000Z',
    stillUrl: null,
    monitored: true,
    hasFile: false,
    quality: null,
    ...overrides,
  };
}

function seriesItem(overrides: Partial<TvSeriesListItemDto> = {}): TvSeriesListItemDto {
  return {
    id: 'series-1',
    title: 'Inside Job',
    tmdbId: 97727,
    monitored: true,
    qualityProfileId: null,
    qualityProfileName: null,
    posterUrl: null,
    backdropUrl: null,
    backdropUrlLarge: null,
    status: 'Returning Series',
    network: 'Netflix',
    firstAiredAt: '2021-10-22T00:00:00.000Z',
    stats: { total: 30, aired: 30, withFile: 23, missing: 5 },
    bestQuality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
    ...overrides,
  };
}

const CALENDAR: TvCalendarResponse = {
  start: '2026-12-12T00:00:00.000Z',
  end: '2027-01-10T23:59:59.999Z',
  episodes: [episode()],
};

function renderTv(role: UserDto['role'] = 'user', url = '/') {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role, createdAt: '2026-01-01T00:00:00.000Z' },
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter initialEntries={[url]}>
          <Tv />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

async function openCalendarView(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Calendar' }));
}

const showLibrary = (...series: TvSeriesListItemDto[]) =>
  vi.mocked(api.tvSeries).mockResolvedValue({ series, total: series.length });

beforeEach(() => {
  vi.resetAllMocks();
  showLibrary();
  vi.mocked(api.tvCalendar).mockResolvedValue({ start: '', end: '', episodes: [] });
  vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [], total: 0 });
  vi.mocked(api.tvWanted).mockResolvedValue({ upgradeCandidates: [], upgradeCandidatesTotal: 0 });
});

describe('the series library', () => {
  it.each([
    ['its episodes and quality', {}, '23 of 30 episodes · 5 missing · 1080p · web'],
    [
      'nothing that does not apply',
      { stats: { total: 1, aired: 1, withFile: 1, missing: 0 }, bestQuality: null },
      '1 of 1 episode',
    ],
    [
      'that it needs a match and is not monitored',
      { tmdbId: null, monitored: false, stats: { total: 0, aired: 0, withFile: 0, missing: 0 }, bestQuality: null },
      'No episodes yet · Needs identify · Not monitored',
    ],
  ] satisfies [string, Partial<TvSeriesListItemDto>, string][])('says %s', async (_name, overrides, caption) => {
    showLibrary(seriesItem(overrides));
    renderTv();
    expect(await screen.findByText(caption)).toBeInTheDocument();
  });

  it('opens a series, and for an admin the match of one that has none', async () => {
    showLibrary(seriesItem(), seriesItem({ id: 'series-2', title: 'Abbott Elementary', tmdbId: null }));
    renderTv('admin');
    await waitFor(() =>
      expect(screen.getByRole('link', { name: /Abbott/ })).toHaveAttribute('href', '/tv/series/series-2?identify'),
    );
    expect(screen.getByRole('link', { name: /Inside Job/ })).toHaveAttribute('href', '/tv/series/series-1');
  });

  it('says that it is empty', async () => {
    renderTv();
    expect(await screen.findByText('No series tracked yet.')).toBeInTheDocument();
  });

  it('announces a load failure', async () => {
    vi.mocked(api.tvSeries).mockRejectedValue(new Error('offline'));
    renderTv();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your series.');
  });
});

describe('wanted episodes', () => {
  const artwork = { seriesBackdropUrl: '/wide.jpg', seriesPosterUrl: null };

  it('lists the missing ones and the better versions, and opens the series at their season', async () => {
    vi.mocked(api.tvMissing).mockResolvedValue({
      episodes: [
        { ...episode({ airDate: '2026-11-15T00:00:00.000Z' }), ...artwork },
        { ...episode({ episodeId: 'ep-2', episodeNumber: '8', title: null }), ...artwork },
      ],
      total: 1432,
    });
    vi.mocked(api.tvWanted).mockResolvedValue({
      upgradeCandidates: [
        {
          ...episode({ title: 'Old Copy', seasonNumber: 1, hasFile: true, quality: { resolution: '720p', source: 'hdtv', gradedFrom: 'filename' } }),
          ...artwork,
          preferredQuality: { resolution: '1080p', source: 'web' },
        },
      ],
      upgradeCandidatesTotal: 1,
    });
    const user = renderTv();
    await user.click(await screen.findByRole('button', { name: 'Wanted' }));

    const missing = within((await screen.findByRole('heading', { name: 'Missing, 1432' })).closest('section')!);
    expect(missing.getByRole('link', { name: 'Game On' })).toHaveAttribute('href', '/tv/series/series-1?season=2');
    expect(missing.getByText('Dexter: Resurrection, S2 E7. Aired November 15, 2026.')).toBeInTheDocument();
    expect(missing.getByRole('link', { name: 'Episode 8' })).toBeInTheDocument();
    const upgrades = within((await screen.findByRole('heading', { name: 'Better version available, 1' })).closest('section')!);
    expect(upgrades.getByRole('link', { name: 'Old Copy' })).toHaveAttribute('href', '/tv/series/series-1?season=1');
    expect(
      upgrades.getByText('Dexter: Resurrection, S1 E7. You have 720p · hdtv, your profile prefers 1080p · web.'),
    ).toBeInTheDocument();
  });

  it('keeps one list when the other fails', async () => {
    vi.mocked(api.tvMissing).mockRejectedValue(new Error('offline'));
    renderTv('user', '/?view=wanted');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the missing episodes.');
    expect(await screen.findByText(/^Nothing to upgrade/)).toBeInTheDocument();
  });
});

describe('TV calendar page', () => {
  it('renders the calendar window with episodes grouped by air date', async () => {
    vi.mocked(api.tvCalendar).mockResolvedValue(CALENDAR);
    const user = renderTv();
    await openCalendarView(user);

    expect(await screen.findByText('Game On')).toBeInTheDocument();
    expect(screen.getByText('S02E07')).toBeInTheDocument();
    expect(screen.getByText('Dexter: Resurrection')).toBeInTheDocument();
    // The window label shows the date-only bounds the API was called with.
    expect(screen.getByText(/→/)).toBeInTheDocument();
  });

  it('shows the empty-calendar state', async () => {
    vi.mocked(api.tvCalendar).mockResolvedValue({ start: '', end: '', episodes: [] });
    const user = renderTv();
    await openCalendarView(user);

    expect(await screen.findByText('Nothing airing in this window.')).toBeInTheDocument();
  });

  it('shifts the window forward and back with the navigation buttons', async () => {
    vi.mocked(api.tvCalendar).mockResolvedValue(CALENDAR);
    const user = renderTv();
    await openCalendarView(user);
    await screen.findByText('Game On');
    expect(api.tvCalendar).toHaveBeenCalledTimes(1);
    const firstCall = vi.mocked(api.tvCalendar).mock.calls[0] ?? ['', ''];

    await user.click(screen.getByRole('button', { name: 'Next window' }));
    expect(await screen.findByText('Game On')).toBeInTheDocument();
    expect(api.tvCalendar).toHaveBeenCalledTimes(2);
    const nextCall = vi.mocked(api.tvCalendar).mock.calls[1] ?? ['', ''];
    // The next window starts the day after the current one ends.
    expect(nextCall[0]).not.toBe(firstCall[0]);
    expect(nextCall[0] > firstCall[0]).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Previous window' }));
    expect(api.tvCalendar).toHaveBeenCalledTimes(3);
    const backCall = vi.mocked(api.tvCalendar).mock.calls[2] ?? ['', ''];
    expect(backCall[0]).toBe(firstCall[0]);
  });

  it('reports a calendar load failure', async () => {
    vi.mocked(api.tvCalendar).mockRejectedValue(new Error('network down'));
    const user = renderTv();
    await openCalendarView(user);

    expect(await screen.findByText('Could not load the calendar.')).toBeInTheDocument();
  });

  it('shows quality badges on graded rows and none on ungraded ones (issue #112)', async () => {
    vi.mocked(api.tvCalendar).mockResolvedValue({
      start: '',
      end: '',
      episodes: [
        episode({ quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' } }),
        episode({ episodeId: 'ep-2', episodeNumber: '8', title: 'Slow Day' }),
      ],
    });
    const user = renderTv();
    await openCalendarView(user);

    expect(await screen.findByText('Game On')).toBeInTheDocument();
    expect(screen.getAllByText('1080p · web')).toHaveLength(1);
    // The ungraded calendar row renders no badge of its own.
    expect(screen.queryAllByText(/·/)).toHaveLength(1);
  });
});
