import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Tv from './Tv';
import { api } from '../lib/api';
import type { TvCalendarEpisodeDto, TvCalendarResponse, TvMissingResponse } from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { tvCalendar: vi.fn(), tvMissing: vi.fn() },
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

const CALENDAR: TvCalendarResponse = {
  start: '2026-12-12T00:00:00.000Z',
  end: '2027-01-10T23:59:59.999Z',
  episodes: [episode()],
};

const MISSING: TvMissingResponse = {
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

function renderTv() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <Tv />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.tvCalendar).mockReset();
  vi.mocked(api.tvMissing).mockReset();
});

describe('TV calendar page', () => {
  it('renders the calendar window with episodes grouped by air date', async () => {
    vi.mocked(api.tvCalendar).mockResolvedValue(CALENDAR);
    vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [] });
    renderTv();

    expect(await screen.findByText('Game On')).toBeInTheDocument();
    expect(screen.getByText('S02E07')).toBeInTheDocument();
    expect(screen.getByText('Dexter: Resurrection')).toBeInTheDocument();
    // The window label shows the date-only bounds the API was called with.
    expect(screen.getByText(/→/)).toBeInTheDocument();
    expect(screen.getByText('Nothing missing — every aired episode has a file.')).toBeInTheDocument();
  });

  it('renders the missing list with its count', async () => {
    vi.mocked(api.tvCalendar).mockResolvedValue({ start: '', end: '', episodes: [] });
    vi.mocked(api.tvMissing).mockResolvedValue(MISSING);
    renderTv();

    expect(await screen.findByText('Memory Is a Wonderful Thing')).toBeInTheDocument();
    expect(screen.getByText('2026-11-15')).toBeInTheDocument();
    expect(screen.getByText('S02E06')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('shows the empty-calendar state', async () => {
    vi.mocked(api.tvCalendar).mockResolvedValue({ start: '', end: '', episodes: [] });
    vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [] });
    renderTv();

    expect(await screen.findByText('Nothing airing in this window.')).toBeInTheDocument();
  });

  it('shifts the window forward and back with the navigation buttons', async () => {
    vi.mocked(api.tvCalendar).mockResolvedValue(CALENDAR);
    vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [] });
    const user = userEvent.setup();
    renderTv();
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
    vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [] });
    renderTv();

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
    vi.mocked(api.tvMissing).mockResolvedValue({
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

    expect(await screen.findByText('Game On')).toBeInTheDocument();
    // One badge per graded row — the calendar row and the missing row.
    expect(screen.getAllByText('1080p · web')).toHaveLength(1);
    expect(screen.getAllByText('720p · hdtv')).toHaveLength(1);
    // The ungraded calendar row renders no badge of its own.
    expect(screen.queryAllByText(/·/)).toHaveLength(2);
  });
});