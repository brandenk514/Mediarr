import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type {
  StatsHistoryResponseDto,
  StatsModuleStatsDto,
  StatsOverviewResponseDto,
} from '@mediarr/shared';
import Statistics from './Statistics';
import { api } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import { dateText } from '../lib/dates';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      statsOverview: vi.fn(),
      statsModule: vi.fn(),
      statsHistory: vi.fn(),
    },
  };
});

function moduleStats(
  moduleId: string,
  unit: StatsModuleStatsDto['unit'],
  have: number,
  missing: number,
  more: Partial<StatsModuleStatsDto> = {},
): StatsModuleStatsDto {
  return {
    moduleId,
    unit,
    have,
    missing,
    percent: have + missing === 0 ? null : Math.floor((have * 100) / (have + missing)),
    monitored: have + missing,
    titles: have + missing,
    unmatched: 0,
    addedPerMonth: [{ month: '2026-12', count: have }],
    decades: [{ decade: 1990, count: have }],
    titlesWithoutYear: 0,
    quality: [],
    pipeline: {
      grabbed: 0,
      imported: 0,
      downloading: 0,
      failed: 0,
      grabbedBytes: 0,
      grabbedUnknownSize: 0,
      imports: { succeeded: 0, failed: 0, filesImported: 0, filesSkipped: 0 },
    },
    ...more,
  };
}

const TV = moduleStats('tv', 'episodes', 27, 5, {
  quality: [
    { label: '1080p Web', count: 2 },
    { label: 'ungraded', count: 1 },
  ],
});
const MOVIES = moduleStats('movies', 'movies', 3, 0);

const OVERVIEW: StatsOverviewResponseDto = {
  modules: [TV, MOVIES],
  totals: {
    grabbed: 46,
    imported: 39,
    downloading: 4,
    failed: 3,
    grabbedBytes: 8000000000,
    grabbedUnknownSize: 2,
    imports: { succeeded: 39, failed: 0, filesImported: 39, filesSkipped: 0 },
  },
  libraries: [],
};

// The grabbed chart covers the last 14 UTC days, so the fixture's days ride
// on the real clock: two days inside the window, one before it.
const NOW = new Date();
function utcDay(offset: number): string {
  return new Date(
    Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate() + offset),
  )
    .toISOString()
    .slice(0, 10);
}
const FIRST_DAY = utcDay(-23);
const MID_DAY = utcDay(-2);
const TODAY = utcDay(0);
/** The grabbed chart's label of a day: "28". */
const dayNumber = (day: string) => String(Number(day.slice(8)));

/** One recorded day of one module, with nothing grabbed unless given. */
function historyRow(
  moduleId: string,
  day: string,
  titles: number,
  grabbedBytes = 0,
): StatsHistoryResponseDto['rows'][number] {
  return {
    moduleId,
    day,
    titles,
    total: titles,
    have: titles,
    missing: 0,
    monitored: titles,
    playtimeMs: 0,
    grabbedBytes,
    grabbedUnknownSize: 0,
    titlesAdded: 0,
  };
}

/** Two recorded days, one per module each, so the "All" view sums them. */
const HISTORY: StatsHistoryResponseDto = {
  firstDay: FIRST_DAY,
  rows: [
    {
      moduleId: 'tv',
      day: FIRST_DAY,
      titles: 30,
      total: 40,
      have: 25,
      missing: 5,
      monitored: 32,
      playtimeMs: 0,
      grabbedBytes: 0,
      grabbedUnknownSize: 0,
      titlesAdded: 5,
    },
    {
      moduleId: 'movies',
      day: FIRST_DAY,
      titles: 4,
      total: 4,
      have: 4,
      missing: 0,
      monitored: 3,
      playtimeMs: 0,
      grabbedBytes: 0,
      grabbedUnknownSize: 0,
      titlesAdded: 0,
    },
    {
      moduleId: 'tv',
      day: MID_DAY,
      titles: 34,
      total: 40,
      have: 27,
      missing: 5,
      monitored: 32,
      playtimeMs: 0,
      grabbedBytes: 1400000000,
      grabbedUnknownSize: 0,
      titlesAdded: 0,
    },
    {
      moduleId: 'movies',
      day: MID_DAY,
      titles: 3,
      total: 3,
      have: 3,
      missing: 0,
      monitored: 3,
      playtimeMs: 0,
      grabbedBytes: 0,
      grabbedUnknownSize: 0,
      titlesAdded: 0,
    },
    {
      moduleId: 'tv',
      day: TODAY,
      titles: 34,
      total: 40,
      have: 27,
      missing: 5,
      monitored: 32,
      playtimeMs: 0,
      grabbedBytes: 6600000000,
      grabbedUnknownSize: 2,
      titlesAdded: 0,
    },
    {
      moduleId: 'movies',
      day: TODAY,
      titles: 3,
      total: 3,
      have: 3,
      missing: 0,
      monitored: 3,
      playtimeMs: 0,
      grabbedBytes: 0,
      grabbedUnknownSize: 0,
      titlesAdded: 0,
    },
  ],
};

function renderStats(path = '/stats') {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
  });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <Statistics />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.statsOverview).mockReset();
  vi.mocked(api.statsModule).mockReset();
  vi.mocked(api.statsHistory).mockReset();
  vi.mocked(api.statsOverview).mockResolvedValue(OVERVIEW);
  vi.mocked(api.statsHistory).mockResolvedValue(HISTORY);
});

describe('Statistics page (issue #264)', () => {
  it('shows a completion card per visible module, with the way to missing', async () => {
    renderStats();
    expect(await screen.findByText('84%')).toBeVisible();
    expect(screen.getByText('You have 27 of 32 monitored episodes')).toBeVisible();
    expect(screen.getByRole('link', { name: 'See 5 missing' })).toHaveAttribute(
      'href',
      '/tv?view=wanted',
    );
    expect(screen.getByText('100%')).toBeVisible();
    expect(screen.getByText('You have 3 of 3 monitored movies')).toBeVisible();
    expect(screen.getByText('Nothing missing')).toBeVisible();
  });

  it('switches the whole page to one module', async () => {
    vi.mocked(api.statsModule).mockResolvedValue(moduleStats('tv', 'episodes', 10, 10, {
      quality: [{ label: 'FLAC', count: 4 }],
    }));
    const user = userEvent.setup();
    renderStats();
    await screen.findByText('84%');
    await user.click(screen.getByRole('button', { name: 'TV' }));
    expect(await screen.findByText('50%')).toBeVisible();
    expect(screen.queryByText('100%')).toBeNull();
    expect(api.statsModule).toHaveBeenCalledWith('tv');
    expect(api.statsHistory).toHaveBeenCalledWith({ module: 'tv' });
    expect(screen.getByText('Files by quality: episodes.')).toBeVisible();
    expect(screen.getByText('FLAC')).toBeVisible();
  });

  it('charts the growth from the daily rollup and reads its numbers as text', async () => {
    renderStats();
    expect(await screen.findByText('84%')).toBeVisible();
    // The "All" view sums the modules' rows: 30 + 4 on the first day.
    expect(screen.getByText(`${dateText(FIRST_DAY, 'en')}: 34`)).toBeVisible();
    expect(screen.getByText(`${dateText(TODAY, 'en')}: 37`)).toBeVisible();
    expect(
      screen.getByText(
        `Series and movies in your library. Mediarr records this once a day, starting ${dateText(FIRST_DAY, 'en')}.`,
      ),
    ).toBeVisible();
    expect(screen.getByText('Today')).toBeVisible();
  });

  it('says so while the first daily snapshot has not run', async () => {
    vi.mocked(api.statsHistory).mockResolvedValue({ firstDay: null, rows: [] });
    renderStats();
    expect(await screen.findByText('84%')).toBeVisible();
    expect(
      screen.getByText('Mediarr records the library once a day. The first daily snapshot has not run yet.'),
    ).toBeVisible();
    expect(screen.queryByText(`${dateText(FIRST_DAY, 'en')}: 34`)).toBeNull();
  });

  it('labels the grabbed size as grabbed and counts the unknown ones', async () => {
    renderStats();
    expect(await screen.findByText('84%')).toBeVisible();
    expect(screen.getByText(/It isn't the size of your library, and 2 grabs had no known size\./)).toBeVisible();
    // The bars carry the bare number, so neighbours fit; the text has the unit.
    expect(screen.getByText('1.4')).toBeVisible();
    expect(screen.getByText('6.6')).toBeVisible();
    expect(screen.getByText(`${dayNumber(TODAY)}: 6.6 GB`)).toBeInTheDocument();
  });

  it('names the ungraded group in the quality chart', async () => {
    renderStats();
    expect(await screen.findByText('84%')).toBeVisible();
    expect(screen.getByText('ungraded')).toBeVisible();
    expect(screen.getByText('1080p Web')).toBeVisible();
  });

  it('tries again when the overview failed', async () => {
    vi.mocked(api.statsOverview).mockRejectedValueOnce(new Error('network down'));
    renderStats();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the statistics.');
    vi.mocked(api.statsOverview).mockResolvedValue(OVERVIEW);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('84%')).toBeVisible();
  });

  it('drops hidden modules out of the switch and the cards (#166)', async () => {
    vi.mocked(api.statsOverview).mockResolvedValue({ ...OVERVIEW, modules: [TV] });
    renderStats();
    expect(await screen.findByText('84%')).toBeVisible();
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'TV' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Movies' })).toBeNull();
    expect(screen.queryByText('You have 3 of 3 monitored movies')).toBeNull();
  });

  it('says there is nothing to count when a module tracks nothing (#510)', async () => {
    vi.mocked(api.statsOverview).mockResolvedValue({
      ...OVERVIEW,
      modules: [moduleStats('tv', 'episodes', 0, 0), MOVIES],
    });
    renderStats();
    expect(await screen.findByText('Nothing to count yet.')).toBeVisible();
    // The card's figure; the grabbed chart has dashes of its own.
    expect(screen.getByText('—', { selector: 'p' })).toBeVisible();
    expect(screen.queryByRole('link', { name: /See/ })).toBeNull();
  });

  it('keeps the chosen module in the address', async () => {
    vi.mocked(api.statsModule).mockResolvedValue(TV);
    renderStats('/stats?media=tv');
    expect(await screen.findByText('84%')).toBeVisible();
    expect(api.statsModule).toHaveBeenCalledWith('tv');
    expect(screen.getByRole('button', { name: 'TV' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('names only the visible modules in the captions (#166)', async () => {
    vi.mocked(api.statsOverview).mockResolvedValue({ ...OVERVIEW, modules: [TV, MOVIES] });
    renderStats();
    expect(await screen.findByText('Files by quality: episodes and movies.')).toBeVisible();
    // Added by month and release decade.
    expect(screen.getAllByText('Series and movies in your library.')).toHaveLength(2);
    expect(screen.queryByText(/albums|books/i)).toBeNull();
  });

  it('says that the music qualities count tracks, not albums (#510)', async () => {
    const music = moduleStats('music', 'albums', 8, 1, { quality: [{ label: 'FLAC', count: 112 }] });
    vi.mocked(api.statsOverview).mockResolvedValue({ ...OVERVIEW, modules: [TV, music] });
    vi.mocked(api.statsModule).mockResolvedValue(music);
    renderStats();
    expect(await screen.findByText('Files by quality: episodes and tracks.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Music' }));
    expect(await screen.findByText('Files by quality: tracks.')).toBeVisible();
    expect(screen.getByText('You have 8 of 9 monitored albums')).toBeVisible();
  });

  it('dates the end of the growth chart when today is not recorded', async () => {
    vi.mocked(api.statsHistory).mockResolvedValue({
      firstDay: FIRST_DAY,
      rows: [historyRow('tv', FIRST_DAY, 30), historyRow('tv', MID_DAY, 34)],
    });
    renderStats();
    expect(await screen.findByText(dateText(MID_DAY, 'en'))).toBeVisible();
    expect(screen.queryByText('Today')).toBeNull();
  });

  it('keeps a module at its last figure on a day that lacks its row', async () => {
    // The snapshot stopped after TV today; the movies are still there.
    vi.mocked(api.statsHistory).mockResolvedValue({
      firstDay: MID_DAY,
      rows: [
        historyRow('tv', MID_DAY, 100),
        historyRow('movies', MID_DAY, 2000),
        historyRow('tv', TODAY, 101),
      ],
    });
    renderStats();
    expect(await screen.findByText(`${dateText(TODAY, 'en')}: 2101`)).toBeInTheDocument();
  });

  it.each([
    [4_000_000, '0.004'],
    [40_000_000, '0.04'],
    [300_000, '<0.001'],
    [99_000_000, '0.1'],
    [10_200_000_000, '10.2'],
  ])('shows %i grabbed bytes as %s GB, never as 0.0', async (bytes, text) => {
    vi.mocked(api.statsHistory).mockResolvedValue({
      firstDay: TODAY,
      rows: [historyRow('tv', TODAY, 3, bytes)],
    });
    renderStats();
    expect(await screen.findByText(text)).toBeVisible();
    expect(screen.getByText(`${dayNumber(TODAY)}: ${text} GB`)).toBeInTheDocument();
  });

  it('tells days without a record from days without grabs', async () => {
    vi.mocked(api.statsHistory).mockResolvedValue({
      firstDay: MID_DAY,
      rows: [historyRow('tv', MID_DAY, 3), historyRow('tv', TODAY, 3)],
    });
    renderStats();
    expect(
      await screen.findByText(
        /Today's figure can still grow: the next daily record completes it\. Mediarr has no record of the days with a dash\./,
      ),
    ).toBeVisible();
    expect(screen.getByText(`${dayNumber(utcDay(-1))}: not recorded`)).toBeInTheDocument();
    expect(screen.queryByText(`${dayNumber(MID_DAY)}: not recorded`)).toBeNull();
    expect(screen.getAllByText('—')).toHaveLength(12);
  });

  it('mentions no dashes when every day of the window is recorded', async () => {
    vi.mocked(api.statsHistory).mockResolvedValue({
      firstDay: utcDay(-13),
      rows: Array.from({ length: 14 }, (_, index) => historyRow('tv', utcDay(index - 13), 3)),
    });
    renderStats();
    expect(await screen.findByText(/the next daily record completes it\.$/)).toBeVisible();
    expect(screen.queryByText('—')).toBeNull();
  });
});
