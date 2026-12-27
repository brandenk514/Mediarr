import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import Tv from './Tv';
import { api } from '../lib/api';
import type {
  TvCalendarEpisodeDto,
  TvCalendarResponse,
  TvMissingResponse,
  TvSeriesListItemDto,
  TvSeriesListResponse,
} from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { tvCalendar: vi.fn(), tvMissing: vi.fn(), tvSeries: vi.fn() },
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
    stats: { total: 30, aired: 30, withFile: 23 },
    bestQuality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
    ...overrides,
  };
}

const CALENDAR: TvCalendarResponse = {
  start: '2026-12-12T00:00:00.000Z',
  end: '2027-01-10T23:59:59.999Z',
  episodes: [episode()],
};

const MISSING: TvMissingResponse = {
  total: 1,
  episodes: [
    episode({
      episodeId: 'ep-0',
      episodeNumber: '6',
      title: 'Memory Is a Wonderful Thing',
      airDate: '2026-11-15T00:00:00.000Z',
      hasFile: false,
    }),
  ],
};

// One matched series (poster, badge, files) and one needs-identify series
// (no poster, no provider id, zero stats) — the two grid states together.
const LIBRARY: TvSeriesListResponse = {
  total: 2,
  series: [
    seriesItem(),
    seriesItem({
      id: 'series-2',
      title: 'Abbott Elementary',
      tmdbId: null,
      posterUrl: 'https://image.invalid/abbott.jpg',
      stats: { total: 0, aired: 0, withFile: 0 },
      bestQuality: null,
    }),
  ],
};

function renderTv() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Tv />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The grid is the default view; the #104 views live behind the toggle. */
async function openCalendarView(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Calendar' }));
}

beforeEach(() => {
  vi.mocked(api.tvCalendar).mockReset();
  vi.mocked(api.tvMissing).mockReset();
  vi.mocked(api.tvSeries).mockReset();
  // Sensible defaults so tests that do not exercise a view stay quiet.
  vi.mocked(api.tvSeries).mockResolvedValue({ series: [], total: 0 });
  vi.mocked(api.tvCalendar).mockResolvedValue({ start: '', end: '', episodes: [] });
  vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [], total: 0 });
});

describe('TV series grid (issue #124)', () => {
  it('renders the series grid by default with titles, counts and badges', async () => {
    vi.mocked(api.tvSeries).mockResolvedValue(LIBRARY);
    renderTv();

    expect(await screen.findByText('Inside Job')).toBeInTheDocument();
    expect(screen.getByText('Abbott Elementary')).toBeInTheDocument();
    expect(screen.getByText('23/30')).toBeInTheDocument();
    expect(screen.getByText('1080p · web')).toBeInTheDocument();
    // The untracked series shows its zero counts and no badge.
    expect(screen.getByText('0/0')).toBeInTheDocument();
  });

  it('shows the needs-identify pill only for unmatched series', async () => {
    vi.mocked(api.tvSeries).mockResolvedValue(LIBRARY);
    renderTv();

    expect(await screen.findByText('Needs identify')).toBeInTheDocument();
    expect(screen.getAllByText('Needs identify')).toHaveLength(1);
  });

  it('renders poster images and falls back to initial tiles', async () => {
    vi.mocked(api.tvSeries).mockResolvedValue(LIBRARY);
    renderTv();

    // Inside Job has no poster — the fallback tile shows its initial.
    expect(await screen.findByText('I')).toBeInTheDocument();
    const poster = screen.getByRole('img', { name: 'Abbott Elementary' });
    expect(poster).toHaveAttribute('src', 'https://image.invalid/abbott.jpg');
  });

  it('links every card to its series detail route', async () => {
    vi.mocked(api.tvSeries).mockResolvedValue(LIBRARY);
    renderTv();

    await screen.findByText('Inside Job');
    expect(
      screen.getAllByRole('link').map((link) => link.getAttribute('href')),
    ).toEqual(['/tv/series/series-1', '/tv/series/series-2']);
  });

  it('shows the empty-library state', async () => {
    renderTv();

    expect(await screen.findByText('No series tracked yet.')).toBeInTheDocument();
  });

  it('reports a series load failure', async () => {
    vi.mocked(api.tvSeries).mockRejectedValue(new Error('network down'));
    renderTv();

    expect(await screen.findByText('Could not load your series.')).toBeInTheDocument();
  });

  it('keeps the calendar view reachable behind the toggle', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeries).mockResolvedValue(LIBRARY);
    vi.mocked(api.tvCalendar).mockResolvedValue(CALENDAR);
    renderTv();

    expect(await screen.findByText('Inside Job')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Calendar' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    await openCalendarView(user);
    expect(await screen.findByText('Game On')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Calendar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.queryByText('Inside Job')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Series' }));
    expect(await screen.findByText('Inside Job')).toBeInTheDocument();
  });
});

describe('TV calendar page', () => {
  it('renders the calendar window with episodes grouped by air date', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvCalendar).mockResolvedValue(CALENDAR);
    vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [], total: 0 });
    renderTv();
    await openCalendarView(user);

    expect(await screen.findByText('Game On')).toBeInTheDocument();
    expect(screen.getByText('S02E07')).toBeInTheDocument();
    expect(screen.getByText('Dexter: Resurrection')).toBeInTheDocument();
    // The window label shows the date-only bounds the API was called with.
    expect(screen.getByText(/→/)).toBeInTheDocument();
    expect(screen.getByText('Nothing missing — every aired episode has a file.')).toBeInTheDocument();
  });

  it('renders the missing list with its count', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvCalendar).mockResolvedValue({ start: '', end: '', episodes: [] });
    vi.mocked(api.tvMissing).mockResolvedValue(MISSING);
    renderTv();
    await openCalendarView(user);

    expect(await screen.findByText('Memory Is a Wonderful Thing')).toBeInTheDocument();
    expect(screen.getByText('2026-11-15')).toBeInTheDocument();
    expect(screen.getByText('S02E06')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('shows the empty-calendar state', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvCalendar).mockResolvedValue({ start: '', end: '', episodes: [] });
    vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [], total: 0 });
    renderTv();
    await openCalendarView(user);

    expect(await screen.findByText('Nothing airing in this window.')).toBeInTheDocument();
  });

  it('shifts the window forward and back with the navigation buttons', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvCalendar).mockResolvedValue(CALENDAR);
    vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [], total: 0 });
    renderTv();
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
    const user = userEvent.setup();
    vi.mocked(api.tvCalendar).mockRejectedValue(new Error('network down'));
    vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [], total: 0 });
    renderTv();
    await openCalendarView(user);

    expect(await screen.findByText('Could not load the calendar.')).toBeInTheDocument();
  });

  it('shows quality badges on graded rows and none on ungraded ones (issue #112)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvCalendar).mockResolvedValue({
      start: '',
      end: '',
      episodes: [
        episode({ quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' } }),
        episode({ episodeId: 'ep-2', episodeNumber: '8', title: 'Slow Day' }),
      ],
    });
    vi.mocked(api.tvMissing).mockResolvedValue({
      total: 1,
      episodes: [
        episode({
          episodeId: 'ep-0',
          title: 'Missing One',
          airDate: '2026-11-15T00:00:00.000Z',
          quality: { resolution: '720p', source: 'hdtv', gradedFrom: 'filename' },
        }),
      ],
    });
    renderTv();
    await openCalendarView(user);

    expect(await screen.findByText('Game On')).toBeInTheDocument();
    // One badge per graded row — the calendar row and the missing row.
    expect(screen.getAllByText('1080p · web')).toHaveLength(1);
    expect(screen.getAllByText('720p · hdtv')).toHaveLength(1);
    // The ungraded calendar row renders no badge of its own.
    expect(screen.queryAllByText(/·/)).toHaveLength(2);
  });
});