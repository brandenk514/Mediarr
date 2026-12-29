import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { CalendarItemDto, UserDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import { calendarEpisode, calendarItem } from '../test/calendar-item';
import Calendar from './Calendar';

/** The calendar for all media types (issue #597). */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      calendar: vi.fn(),
      moduleVisibility: vi.fn(),
      tvMissing: vi.fn(),
      wantedGets: vi.fn(),
      getWanted: vi.fn(),
    },
  };
});

function Url() {
  const { pathname, search } = useLocation();
  return <output data-testid="url">{pathname + search}</output>;
}

function show(
  items: CalendarItemDto[],
  { url = '/calendar', role = 'user' }: { url?: string; role?: UserDto['role'] } = {},
) {
  // Like the server: only what lies within the days asked for.
  vi.mocked(api.calendar).mockImplementation(async (start, end) => ({
    start,
    end,
    items: items.filter(({ date }) => date >= start && date <= end),
  }));
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role, createdAt: '2026-01-01T00:00:00.000Z' },
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter initialEntries={[url]}>
          <Calendar />
          <Url />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const url = () => screen.getByTestId('url').textContent;
/** The section below the grid. */
const dayBelow = async (name: RegExp) =>
  within((await screen.findByRole('heading', { level: 2, name })).closest('section')!);

beforeEach(() => {
  vi.resetAllMocks();
  // A Tuesday. Only the date is fake, so that waiting still works.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 29, 20) });
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
  vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [], total: 0 });
  vi.mocked(api.wantedGets).mockResolvedValue({ items: [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const NEW_YEAR = [
  calendarEpisode('Robin Hood', '10', '2027-01-01'),
  calendarItem({ mediaType: 'movie', id: 'Nosferatu', date: '2027-01-01', releaseDateType: 'digital' }),
  calendarItem({ mediaType: 'music', id: 'The Planets', date: '2027-01-01', artistName: 'Holst' }),
  calendarItem({ mediaType: 'book', id: 'Moby-Dick', date: '2027-01-01', authorName: 'Melville' }),
];

describe('the grid', () => {
  it('asks for four weeks from Sunday, and moves by four weeks', async () => {
    const user = show([]);
    expect(await screen.findByRole('heading', { name: 'December 27 to January 23' })).toBeInTheDocument();
    expect(api.calendar).toHaveBeenLastCalledWith('2026-12-27', '2027-01-23');
    expect(await screen.findByText('No releases in these weeks.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.getByRole('heading', { name: 'January 24 to February 20, 2027' })).toBeInTheDocument();
    expect(api.calendar).toHaveBeenLastCalledWith('2027-01-24', '2027-02-20');
    expect(url()).toBe('/calendar?from=2027-01-24');

    await user.click(screen.getByRole('button', { name: 'Today' }));
    await user.click(screen.getByRole('button', { name: 'Earlier' }));
    expect(api.calendar).toHaveBeenLastCalledWith('2026-11-29', '2026-12-26');
  });

  it('says the date with every release, and folds a busy day', async () => {
    show([...NEW_YEAR, calendarEpisode('Space Patrol', '22', '2027-01-03')]);
    expect(
      await screen.findByRole('button', { name: /^Sunday, January 3: Space Patrol ?, Series, S1 E22$/ }),
    ).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: /^Friday, January 1:/ });
    expect(buttons).toHaveLength(3);
    expect(buttons[2]).toHaveAccessibleName('Friday, January 1: +2 more');
  });

  it('shows three releases without folding them', async () => {
    show(NEW_YEAR.slice(0, 3));
    expect(await screen.findAllByRole('button', { name: /^Friday, January 1:/ })).toHaveLength(3);
    expect(screen.queryByText(/more$/)).not.toBeInTheDocument();
  });

  it('lists the picked day below, each release with a link of its own', async () => {
    const user = show([calendarEpisode('Robin Hood', '9', '2026-12-30'), ...NEW_YEAR]);
    // The next day with a release, until one is picked.
    await dayBelow(/^Wednesday, December 30 1 release$/);

    await user.click(screen.getByRole('button', { name: /\+2 more$/ }));
    const heading = screen.getByRole('heading', { name: /^Friday, January 1 4 releases$/ });
    expect(heading).toHaveFocus();
    const day = await dayBelow(/^Friday, January 1/);
    expect(day.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/tv/series/Robin Hood?season=1',
      '/movies/Nosferatu',
      '/music/albums/The Planets',
      '/books/books/Moby-Dick',
    ]);
    expect(day.getByText('S1 E10, Part 10')).toBeInTheDocument();
    expect(day.getAllByText('Not out yet')).toHaveLength(4);
    expect(day.queryByRole('button')).not.toBeInTheDocument();
  });

  it('moves the focus for a pick only, not when the picked day shows again', async () => {
    // Without a book, so that the picked day is gone under Books.
    const user = show([...NEW_YEAR.slice(0, 3), calendarEpisode('Space Patrol', '22', '2027-01-25')]);
    await user.click(await screen.findByRole('button', { name: /^Friday, January 1: Robin Hood/ }));
    expect(screen.getByRole('heading', { name: /^Friday, January 1 / })).toHaveFocus();

    // Other weeks, another view and another media type, each there and back.
    for (const [away, back] of [['Later', 'Earlier'], ['List', 'Month'], ['Books', 'Everything']] as const) {
      await user.click(screen.getByRole('button', { name: away }));
      if (away === 'Later') await dayBelow(/^Monday, January 25/);
      await user.click(screen.getByRole('button', { name: back }));
      await dayBelow(/^Friday, January 1 3 releases$/);
      expect(screen.getByRole('button', { name: back })).toHaveFocus();
    }

    // The same release once more is a pick again.
    await user.click(screen.getByRole('button', { name: /^Friday, January 1: Robin Hood/ }));
    expect(screen.getByRole('heading', { name: /^Friday, January 1 / })).toHaveFocus();
  });

  it('joins the episodes of a series, and lists them one by one below', async () => {
    show([
      calendarEpisode('Robin Hood', '7', '2026-12-29', { status: 'in_library' }),
      calendarEpisode('Robin Hood', '8', '2026-12-29', { status: 'missing' }),
    ]);
    expect(
      await screen.findByRole('button', { name: /^Tuesday, December 29: Robin Hood ?, Series, S1 E7 and E8, 1 missing$/ }),
    ).toBeInTheDocument();
    const day = await dayBelow(/^Today, Tuesday, December 29 2 releases$/);
    expect(day.getByText('In your library')).toBeInTheDocument();
    expect(day.getByText('Missing')).toBeInTheDocument();
  });

  it('gets a missing release', async () => {
    vi.mocked(api.getWanted).mockResolvedValue({ id: 'Robin Hood-8', state: 'searching', reason: null });
    const user = show([calendarEpisode('Robin Hood', '8', '2026-12-29', { status: 'missing' })], {
      role: 'admin',
    });
    await user.click(await screen.findByRole('button', { name: 'Get Robin Hood, S1 E8' }));
    expect(api.getWanted).toHaveBeenCalledWith('tv', 'Robin Hood-8', { upgrade: false });
  });

  it.each(['Pacific/Kiritimati', 'Pacific/Honolulu'])('keeps releases on their day in %s', async (zone) => {
    vi.stubEnv('TZ', zone);
    show([calendarEpisode('Robin Hood', '10', '2027-01-01')]);
    expect(await screen.findByRole('button', { name: /^Friday, January 1: Robin Hood/ })).toBeInTheDocument();
  });
});

describe('the media types', () => {
  it('shows one of them, and says when it has nothing', async () => {
    const user = show(NEW_YEAR.slice(0, 2));
    await user.click(await screen.findByRole('button', { name: 'Movies' }));
    expect(await screen.findByRole('button', { name: /^Friday, January 1: Nosferatu/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Robin Hood/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Music' }));
    expect(screen.getByText('No releases under Music in these weeks.')).toBeInTheDocument();
    expect(url()).toBe('/calendar?type=music');
  });

  it('leaves out hidden ones, with the missing episodes', async () => {
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['tv'] });
    show([]);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'TV' })).not.toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: /missing episodes/i })).not.toBeInTheDocument();
  });
});

describe('the list', () => {
  it('has every release under its date, and is the usual view on a phone', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const user = show([calendarEpisode('Robin Hood', '9', '2026-12-29'), ...NEW_YEAR]);
    const headings = await screen.findAllByRole('heading', { level: 3 });
    expect(headings.map(({ textContent }) => textContent)).toEqual([
      'Today, Tuesday, December 29',
      'Friday, January 1',
    ]);
    expect(within(headings[1]!.closest('section')!).getAllByRole('listitem')).toHaveLength(4);
    await user.click(screen.getByRole('button', { name: 'Month' }));
    expect(url()).toBe('/calendar?view=month');
    expect(screen.getByRole('button', { name: /\+2 more$/ })).toBeInTheDocument();
  });
});

describe('the missing episodes', () => {
  it('are searched without leaving the weeks', async () => {
    vi.mocked(api.tvMissing).mockResolvedValue({
      episodes: [
        {
          episodeId: 'e1', seriesId: 's1', seriesTitle: 'Sherlock Holmes', seasonNumber: 1,
          episodeNumber: '9', title: 'Harry Crocker', airDate: '2026-10-21T00:00:00.000Z',
          stillUrl: null, monitored: true, hasFile: false, quality: null,
          seriesBackdropUrl: null, seriesPosterUrl: null,
        },
      ],
      total: 1,
    });
    const user = show([], { url: '/calendar?from=2027-01-24&type=tv&page=2' });
    expect(await screen.findByRole('heading', { name: '1 missing episode' })).toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: 'Search missing episodes' }), 'harry');
    await waitFor(() => expect(url()).toBe('/calendar?from=2027-01-24&type=tv&q=harry'));
    expect(api.tvMissing).toHaveBeenLastCalledWith({ q: 'harry', limit: 50, offset: 0 });
  });

  it('do not undo what was chosen while the search waited for the typing to rest', async () => {
    const user = show([]);
    await user.type(await screen.findByRole('searchbox', { name: 'Search missing episodes' }), 'harry');
    await user.click(screen.getByRole('button', { name: 'Later' }));
    await user.click(screen.getByRole('button', { name: 'Movies' }));
    // Still within the pause.
    expect(url()).toBe('/calendar?from=2027-01-24&type=movie');
    await waitFor(() => expect(url()).toBe('/calendar?from=2027-01-24&type=movie&q=harry'));
  });
});

it('offers another try when the calendar does not load', async () => {
  vi.mocked(api.calendar).mockRejectedValueOnce(new Error('offline'));
  const user = show(NEW_YEAR);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the calendar.');
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('button', { name: /\+2 more$/ })).toBeInTheDocument();
});
