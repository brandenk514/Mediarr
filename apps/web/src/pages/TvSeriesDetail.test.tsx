import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TvSeriesDetail from './TvSeriesDetail';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type {
  ProgressSeriesDto,
  TvMetadataSearchHit,
  TvQualityProfileDto,
  TvSeriesSeasonDto,
  TvSeriesSeasonEpisodeDto,
  TvSeriesSummaryDto,
  UserDto,
} from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      wantedGets: vi.fn(),
      getWanted: vi.fn(),
      getAllWanted: vi.fn(),
      tvSeriesSummary: vi.fn(),
      tvSeriesSeason: vi.fn(),
      tvSeriesGrabs: vi.fn(),
      tvMetadataSearch: vi.fn(),
      tvReleasesSearch: vi.fn(),
      setSeriesMonitored: vi.fn(),
      removeSeries: vi.fn(),
      identifySeriesTmdbId: vi.fn(),
      setSeriesQualityProfile: vi.fn(),
      qualityProfiles: vi.fn(),
      moduleVisibility: vi.fn(),
      discoverTitle: vi.fn(),
      seriesProgress: vi.fn(),
      setPlayed: vi.fn(),
    },
  };
});

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
};

const VIEWER: UserDto = {
  id: 'u2',
  username: 'viewer',
  role: 'user',
  createdAt: '2026-12-09T00:00:00.000Z',
};

const PROFILE: TvQualityProfileDto = {
  id: 'qp-1',
  name: 'HD',
  isDefault: false,
  qualities: [{ resolution: '1080p', source: 'web' }],
  upgradeAllowed: false,
  createdAt: '2026-12-09T00:00:00.000Z',
};

const HIT: TvMetadataSearchHit = {
  tmdbId: 1234,
  title: 'Abbott Elementary',
  overview: 'A mockumentary.',
  posterUrl: null,
  firstAiredAt: '2021-12-07',
};

function detailFixture(overrides: Partial<TvSeriesSummaryDto> = {}): TvSeriesSummaryDto {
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
    stats: { total: 30, aired: 30, withFile: 23, missing: 0 },
    bestQuality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
    overview: 'A conspiracy-theory action comedy.',
    path: '/tv/Inside Job',
    seasons: [{ seasonNumber: 1, episodes: 2, missing: 0 }],
    newestSeason: 1,
    ...overrides,
  };
}

function episode(
  episodeNumber: string,
  overrides: Partial<TvSeriesSeasonEpisodeDto> = {},
): TvSeriesSeasonEpisodeDto {
  return {
    episodeId: `ep-${episodeNumber}`,
    seasonNumber: 1,
    episodeNumber,
    title: `Title ${episodeNumber}`,
    airDate: '2021-10-22T00:00:00.000Z',
    stillUrl: null,
    hasFile: true,
    quality: null,
    state: 'inLibrary',
    canPlay: true,
    ...overrides,
  };
}

function season(seasonNumber: number, episodes: TvSeriesSeasonEpisodeDto[]): TvSeriesSeasonDto {
  return { seasonNumber, episodes };
}

/** Of someone who is at this episode, and has played others. */
function progress(
  current: TvSeriesSeasonEpisodeDto | null,
  played: string[] = [],
): ProgressSeriesDto {
  const at = current && { ...current, id: current.episodeId };
  const state = { positionMs: null, durationMs: null, place: null, progress: null, played: true };
  return {
    ...{ notInterested: false, hasFile: true, played: false, current: at, play: at },
    episodes: played.map((episodeId) => ({ ...state, episodeId })),
  };
}

function renderDetail(
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const onUnknown = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/tv/series/series-1']}>
          <Routes>
            <Route path="/tv/series/:id" element={<TvSeriesDetail onUnknown={onUnknown} />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { onUnknown };
}

/** Opens the pop-up on its second tab: Manage for admins, Details for everyone else. */
async function renderManage(
  user: ReturnType<typeof userEvent.setup>,
  tab: 'Manage' | 'Details' = 'Manage',
) {
  renderDetail();
  await user.click(await screen.findByRole('tab', { name: tab }));
}

/** What the Details list says next to a label. */
function detailOf(label: string): HTMLElement {
  return within(screen.getByText(label, { selector: 'dt' }).parentElement!).getByRole('definition');
}

const episodeRows = () => within(screen.getByRole('tabpanel')).queryAllByRole('listitem');

/** The identify panel's open→search steps, repeated by several tests. */
async function openIdentifyPanel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Identify' }));
}

async function searchFor(
  user: ReturnType<typeof userEvent.setup>,
  term: string,
): Promise<void> {
  const field = screen.getByRole('searchbox', { name: 'Search TMDB' });
  await user.clear(field);
  await user.type(field, term);
  await user.click(screen.getByRole('button', { name: 'Search TMDB' }));
}

/** The question before a replacement, and its button. */
const confirmation = () => screen.getByRole('group', { name: /^Replace the match with/ });
const confirmButton = () =>
  within(confirmation()).getByRole('button', { name: 'Replace match' });

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.tvSeriesSummary).mockReset();
  vi.mocked(api.tvSeriesSeason).mockReset();
  vi.mocked(api.tvSeriesGrabs).mockReset();
  vi.mocked(api.tvMetadataSearch).mockReset();
  vi.mocked(api.tvReleasesSearch).mockReset();
  vi.mocked(api.setSeriesMonitored).mockReset();
  vi.mocked(api.identifySeriesTmdbId).mockReset();
  vi.mocked(api.setSeriesQualityProfile).mockReset();
  vi.mocked(api.qualityProfiles).mockReset();
  // Defaults: signed-in admin, a loaded detail, empty profile list and hits.
  vi.mocked(api.moduleVisibility).mockReset().mockResolvedValue({ hidden: [] });
  vi.mocked(api.discoverTitle).mockReset().mockRejectedValue(new ApiError(404, { error: 'not_found' }));
  vi.mocked(api.seriesProgress).mockReset().mockResolvedValue(progress(null));
  vi.mocked(api.setPlayed).mockReset().mockResolvedValue({ undoId: 'undo' });
  vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
  vi.mocked(api.tvSeriesSummary).mockResolvedValue(detailFixture());
  vi.mocked(api.tvSeriesSeason).mockResolvedValue(season(1, [episode('1'), episode('2')]));
  vi.mocked(api.wantedGets).mockReset().mockResolvedValue({ items: [] });
  vi.mocked(api.getWanted).mockReset();
  vi.mocked(api.getAllWanted).mockReset();
  vi.mocked(api.tvSeriesGrabs).mockResolvedValue({ grabs: [] });
  vi.mocked(api.tvMetadataSearch).mockResolvedValue([]);
  vi.mocked(api.tvReleasesSearch).mockResolvedValue({ results: [], errors: [] });
  vi.mocked(api.qualityProfiles).mockResolvedValue([]);
  vi.mocked(api.setSeriesMonitored).mockResolvedValue({ seriesId: 'series-1', monitored: false });
  vi.mocked(api.identifySeriesTmdbId).mockResolvedValue({
    seriesId: 'series-1',
    tmdbId: 1234,
    purged: 0,
    retained: 0,
  });
  vi.mocked(api.setSeriesQualityProfile).mockResolvedValue({
    seriesId: 'series-1',
    profileId: null,
  });
});

describe('the pop-up of a series (#590)', () => {
  it('shows its status, facts and details', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(
      detailFixture({
        monitored: false,
        seasons: [
          { seasonNumber: 0, episodes: 1, missing: 0 },
          { seasonNumber: 1, episodes: 10, missing: 1 },
          { seasonNumber: 2, episodes: 10, missing: 2 },
        ],
      }),
    );
    renderDetail();

    const dialog = await screen.findByRole('dialog', { name: 'Inside Job' });
    expect(await screen.findByRole('heading', { name: 'Inside Job' })).toBeInTheDocument();
    expect(
      within(dialog).getByText('In your library · 3 episodes missing · Not monitored'),
    ).toBeInTheDocument();
    expect(screen.getByText('A conspiracy-theory action comedy.')).toBeInTheDocument();
    // The specials are not a season of their own here.
    for (const fact of ['2021 series', '2 seasons', '1080p · web', 'Netflix']) {
      expect(screen.getByText(fact)).toBeInTheDocument();
    }

    await user.click(screen.getByRole('tab', { name: 'Manage' }));
    expect(detailOf('Status')).toHaveTextContent('Returning Series');
    expect(detailOf('Network')).toHaveTextContent('Netflix');
    expect(detailOf('First aired')).toHaveTextContent('October 22, 2021');
    expect(detailOf('Files')).toHaveTextContent('23 of 30 episodes');
    expect(detailOf('Quality profile')).toHaveTextContent('Default profile');
    expect(detailOf('Folder')).toHaveTextContent('/tv/Inside Job');
    expect(detailOf('TMDB')).toHaveTextContent('Matched');
  });

  it('leaves an unknown series to the "not found" page', async () => {
    vi.mocked(api.tvSeriesSummary).mockRejectedValue(new ApiError(404, { error: 'not_found' }));
    const { onUnknown } = renderDetail();
    await waitFor(() => expect(onUnknown).toHaveBeenCalled());
  });

  it('reports a load failure', async () => {
    vi.mocked(api.tvSeriesSummary).mockRejectedValue(new Error('network down'));
    renderDetail();
    expect(await screen.findByText('Could not load the series.')).toBeInTheDocument();
  });
});

describe('the Episodes tab (#590)', () => {
  it('gives each episode one state, and a row whatever is unknown about it', async () => {
    vi.mocked(api.tvSeriesSeason).mockResolvedValue(
      season(1, [
        episode('1', {
          title: 'Pilot',
          quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
        }),
        episode('2-3', { airDate: null }),
        episode('4', { state: 'missing', hasFile: false }),
        episode('5', { state: 'untracked', hasFile: false }),
        episode('6', { state: 'notAired', hasFile: false, airDate: '2031-01-05T00:00:00.000Z' }),
        episode('7', { state: 'notAired', hasFile: false, airDate: null, title: null }),
      ]),
    );
    renderDetail();

    await screen.findByText('Pilot');
    expect(episodeRows().map((row) => [...row.querySelectorAll('p')].map((p) => p.textContent))).toEqual([
      ['Episode 1 Pilot', 'October 22, 2021 · In your library · 1080p · web'],
      ['Episode 2-3 Title 2-3', 'In your library'],
      ['Episode 4 Title 4', 'Missing. Aired October 22, 2021'],
      ['Episode 5 Title 5', 'No file · Aired October 22, 2021'],
      ['Episode 6 Title 6', 'Airs January 5, 2031'],
      ['Episode 7', 'No air date yet'],
    ]);
  });

  it('opens on the newest season and loads the others when they are picked', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(
      detailFixture({
        seasons: [
          { seasonNumber: 0, episodes: 1, missing: 0 },
          { seasonNumber: 1, episodes: 10, missing: 0 },
          { seasonNumber: 2, episodes: 8, missing: 3 },
        ],
        newestSeason: 2,
      }),
    );
    vi.mocked(api.tvSeriesSeason).mockImplementation(async (_id, number) =>
      season(number, [episode('1', { title: `First of ${number}` })]),
    );
    renderDetail();

    const picker = await screen.findByRole('combobox', { name: 'Season' });
    expect(picker).toHaveDisplayValue('Season 2');
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Season 1',
      'Season 2',
      'Specials',
    ]);
    expect(screen.getByText('8 episodes · 3 missing')).toBeInTheDocument();
    expect(await screen.findByText('First of 2')).toBeInTheDocument();
    expect(api.tvSeriesSeason).toHaveBeenCalledTimes(1);

    await user.selectOptions(picker, 'Specials');
    expect(await screen.findByText('First of 0')).toBeInTheDocument();
    expect(screen.getByText('1 episode')).toBeInTheDocument();
    expect(api.tvSeriesSeason).toHaveBeenLastCalledWith('series-1', 0);

    // Still picked after a look at the other tab.
    await user.click(screen.getByRole('tab', { name: 'Manage' }));
    await user.click(screen.getByRole('tab', { name: 'Episodes' }));
    expect(screen.getByRole('combobox', { name: 'Season' })).toHaveDisplayValue('Specials');
  });

  it('opens on the season and the episode where the user is (#612)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(
      detailFixture({
        seasons: [
          { seasonNumber: 1, episodes: 39, missing: 0 },
          { seasonNumber: 2, episodes: 8, missing: 0 },
        ],
        newestSeason: 2,
      }),
    );
    const episodes = Array.from({ length: 39 }, (_, index) => episode(String(index + 1)));
    vi.mocked(api.tvSeriesSeason).mockResolvedValue(season(1, episodes));
    vi.mocked(api.seriesProgress).mockResolvedValue(progress(episodes[19]!));
    renderDetail();

    await screen.findByText('Title 20');
    expect(api.tvSeriesSeason).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('combobox', { name: 'Season' })).toHaveDisplayValue('Season 1');
    expect(episodeRows()).toHaveLength(10);
    expect(episodeRows()[0]).toHaveTextContent('Title 19');
    await user.click(screen.getByRole('button', { name: 'Show more episodes' }));
    expect(episodeRows()).toHaveLength(21);
    expect(episodeRows()[10]).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Show earlier episodes' }));
    expect(episodeRows()).toHaveLength(39);
    expect(episodeRows()[0]).toHaveFocus();
  });

  it('opens where the user is now, not where an old answer has them (#612)', async () => {
    const seasons = [1, 2, 3].map((seasonNumber) => ({ seasonNumber, episodes: 1, missing: 0 }));
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(detailFixture({ seasons, newestSeason: 3 }));
    const at = (seasonNumber: number) =>
      episode('1', { episodeId: `s${seasonNumber}`, title: `Of season ${seasonNumber}`, seasonNumber });
    vi.mocked(api.tvSeriesSeason).mockImplementation(async (_id, number) => season(number, [at(number)]));
    vi.mocked(api.seriesProgress).mockResolvedValue(progress(at(2)));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['tv', 'series', 'series-1'], detailFixture({ seasons, newestSeason: 3 }));
    queryClient.setQueryData(['progress', 'series', 'series-1'], progress(at(1)));
    // As after an episode that was started from Home.
    await queryClient.invalidateQueries({ queryKey: ['progress'] });
    renderDetail(queryClient);

    await screen.findByText('Of season 2');
    expect(screen.getByRole('combobox', { name: 'Season' })).toHaveDisplayValue('Season 2');
    expect(api.tvSeriesSeason).not.toHaveBeenCalledWith('series-1', 1);
  });

  it('opens on the newest season when nobody can say where the user is (#612)', async () => {
    vi.mocked(api.seriesProgress).mockRejectedValue(new ApiError(500, { error: 'internal' }));
    renderDetail();
    expect(await screen.findByText('Title 1')).toBeInTheDocument();
  });

  it('marks a season as played, and stays on it (#612)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(
      detailFixture({
        seasons: [
          { seasonNumber: 1, episodes: 3, missing: 1 },
          { seasonNumber: 2, episodes: 1, missing: 0 },
        ],
        newestSeason: 2,
      }),
    );
    const first = [episode('1'), episode('2'), episode('3', { state: 'missing', hasFile: false })];
    const second = episode('1', { episodeId: 'later', seasonNumber: 2 });
    vi.mocked(api.tvSeriesSeason).mockImplementation(async (_id, number) =>
      season(number, number === 1 ? first : [second]),
    );
    vi.mocked(api.seriesProgress).mockResolvedValue(progress(first[1]!, ['ep-1']));
    renderDetail();
    const mark = await screen.findByRole('button', { name: 'Mark season as played' });
    vi.mocked(api.seriesProgress).mockResolvedValue(progress(second, ['ep-1', 'ep-2']));
    await user.click(mark);
    expect(api.setPlayed).toHaveBeenCalledWith({
      title: { type: 'series', id: 'series-1', seasonNumber: 1 },
      played: true,
    });
    expect(await screen.findByRole('button', { name: 'Mark season as unplayed' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Season' })).toHaveDisplayValue('Season 1');
  });

  it('shows the start of a long season, and the rest on request', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesSeason).mockResolvedValue(
      season(1, Array.from({ length: 39 }, (_, index) => episode(String(index + 1)))),
    );
    renderDetail();

    await screen.findByText('Title 10');
    expect(episodeRows()).toHaveLength(10);
    await user.click(screen.getByRole('button', { name: 'Show more episodes' }));
    expect(episodeRows()).toHaveLength(39);
    expect(episodeRows()[10]).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Show more episodes' })).not.toBeInTheDocument();
  });

  it('can try again when a season does not load', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesSeason).mockRejectedValueOnce(new Error('network down'));
    renderDetail();

    expect(await screen.findByText('Could not load the episodes.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Title 1')).toBeInTheDocument();
  });

  it('says so when there are no episodes', async () => {
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(
      detailFixture({
        seasons: [],
        newestSeason: null,
        stats: { total: 0, aired: 0, withFile: 0, missing: 0 },
      }),
    );
    renderDetail();

    expect(await screen.findByText(/^No episodes yet\./)).toBeInTheDocument();
    expect(screen.getByText('No episodes in your library yet')).toBeInTheDocument();
    expect(api.tvSeriesSeason).not.toHaveBeenCalled();
  });
});

describe('getting missing episodes (#595)', () => {
  beforeEach(() => {
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(
      detailFixture({ seasons: [{ seasonNumber: 1, episodes: 3, missing: 2 }] }),
    );
    vi.mocked(api.tvSeriesSeason).mockResolvedValue(
      season(1, [
        episode('1'),
        episode('2', { state: 'missing', hasFile: false }),
        episode('3', { state: 'missing', hasFile: false }),
      ]),
    );
  });

  it('gets one episode, and says what became of another', async () => {
    const user = userEvent.setup();
    vi.mocked(api.wantedGets).mockResolvedValue({
      items: [{ id: 'ep-3', state: 'failed', reason: 'nothing_found' }],
    });
    vi.mocked(api.getWanted).mockResolvedValue({ id: 'ep-2', state: 'searching', reason: null });
    renderDetail();
    expect(await screen.findByText('Nothing suitable found.')).toBeInTheDocument();
    // Not for the one that has a file.
    const buttons = screen.getAllByRole('button', { name: /^Get / });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[0]!);
    expect(api.getWanted).toHaveBeenCalledWith('tv', 'ep-2', { upgrade: false });
    expect(await screen.findByRole('button', { name: /^Looking for a release/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('gets all that are missing in the series', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getAllWanted).mockResolvedValue({ queued: 2 });
    renderDetail();
    await user.click(await screen.findByRole('tab', { name: 'Manage' }));
    await user.click(await screen.findByRole('button', { name: 'Get 2 missing' }));
    expect(api.getAllWanted).toHaveBeenCalledWith('tv', { seriesId: 'series-1' });
    expect(await screen.findByText(/^Mediarr is looking for 2 titles\./)).toBeInTheDocument();
  });

  it('is for admins only', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    renderDetail();
    expect(await screen.findAllByText(/^Missing\. Aired/)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Get / })).not.toBeInTheDocument();
  });
});

describe('TV series management controls (issue #125)', () => {
  it('toggles series monitoring', async () => {
    const user = userEvent.setup();
    await renderManage(user);

    const toggle = await screen.findByRole('switch', { name: 'Monitored' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    expect(api.setSeriesMonitored).toHaveBeenCalledWith('series-1', false);
  });

  it('assigns a quality profile and resets to the default', async () => {
    const user = userEvent.setup();
    vi.mocked(api.qualityProfiles).mockResolvedValue([PROFILE]);
    // The invalidation refetch serves the assigned state, then the default.
    vi.mocked(api.tvSeriesSummary)
      .mockResolvedValueOnce(detailFixture())
      .mockResolvedValueOnce(
        detailFixture({ qualityProfileId: 'qp-1', qualityProfileName: 'HD' }),
      );
    await renderManage(user);

    const select = await screen.findByRole('combobox', { name: 'Quality profile' });
    // The select stays disabled until the profile list lands — wait for an
    // option before interacting.
    await screen.findByRole('option', { name: 'HD' });
    await user.selectOptions(select, 'qp-1');
    expect(api.setSeriesQualityProfile).toHaveBeenCalledWith('series-1', 'qp-1');
    await waitFor(() => expect(detailOf('Quality profile')).toHaveTextContent('HD'));

    await user.selectOptions(select, '');
    expect(api.setSeriesQualityProfile).toHaveBeenCalledWith('series-1', null);
  });

  it('removes the series after a question, and says when it may not (#521)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.removeSeries).mockReset().mockRejectedValue(new ApiError(409, { error: 'has_file' }));
    await renderManage(user);
    await user.click(await screen.findByRole('button', { name: 'Remove from library' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(api.removeSeries).toHaveBeenCalledWith('series-1');
    expect(await screen.findByText(/still has files/)).toBeInTheDocument();
  });

  it('hides the management controls from non-admin users', async () => {
    const user = userEvent.setup();
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(detailFixture({ tmdbId: null }));
    await renderManage(user, 'Details');

    // The needs-identify state stays visible — only the mutations are admin-only.
    expect(await screen.findByText('In your library · Needs identify')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Monitored' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Quality profile' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Identify' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove from library' })).toBeNull();
  });
});

describe('the Manage tab, after a look at the episodes', () => {
  async function lookAtEpisodes(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('tab', { name: 'Episodes' }));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Manage' }));
  }

  it('loads only once it is opened', async () => {
    renderDetail();
    await screen.findByText('Title 1');
    expect(api.tvSeriesGrabs).not.toHaveBeenCalled();
    expect(api.qualityProfiles).not.toHaveBeenCalled();
  });

  it('still has both searches with their results', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    await renderManage(user);
    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Abbott');
    await screen.findByText('Abbott Elementary');
    const releases = screen.getByRole('searchbox', { name: 'Search releases' });
    await user.clear(releases);
    await user.type(releases, 'Inside Job S01E02');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    await screen.findByText('No releases found.');

    await lookAtEpisodes(user);

    expect(screen.getByRole('searchbox', { name: 'Search TMDB' })).toHaveValue('Abbott');
    expect(screen.getByText('Abbott Elementary')).toBeVisible();
    expect(screen.getByRole('searchbox', { name: 'Search releases' })).toHaveValue(
      'Inside Job S01E02',
    );
    expect(screen.getByText('No releases found.')).toBeVisible();
  });

  it('says what a replacement did that finished meanwhile', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    let finish = () => {};
    vi.mocked(api.identifySeriesTmdbId).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ seriesId: 'series-1', tmdbId: HIT.tmdbId, purged: 2, retained: 1 });
        }),
    );
    await renderManage(user);
    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Abbott');
    await user.click(await screen.findByRole('button', { name: /^Use this/ }));
    await user.click(confirmButton());

    await user.click(screen.getByRole('tab', { name: 'Episodes' }));
    finish();
    await waitFor(() => expect(api.tvSeriesSummary).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole('tab', { name: 'Manage' }));
    expect(
      await screen.findByText(
        'Match saved. New details arrive with the next metadata refresh. Removed 2 episodes from the old match. Kept 1 episode with files.',
      ),
    ).toBeVisible();
  });
});

describe('TV series manual identify flow (issue #125)', () => {
  it('searches TMDB and identifies the series', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(detailFixture({ tmdbId: null }));
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    await renderManage(user);

    expect(await screen.findByText('In your library · Needs identify')).toBeInTheDocument();
    await openIdentifyPanel(user);
    expect(screen.getByText(/^Mediarr uses the TMDB match/)).toBeInTheDocument();

    await searchFor(user, 'Abbott');
    expect(api.tvMetadataSearch).toHaveBeenCalledWith('Abbott');
    expect(screen.getByText('Abbott Elementary')).toBeInTheDocument();
    expect(screen.getByText('2021')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Identify as/ }));
    await vi.waitFor(() => {
      // The third argument is the replace flag (#131); undefined keeps the
      // plain-identify wire shape.
      expect(api.identifySeriesTmdbId).toHaveBeenCalledWith('series-1', 1234, undefined);
    });
  });

  it('surfaces identify conflicts with actionable text', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(detailFixture({ tmdbId: null }));
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    vi.mocked(api.identifySeriesTmdbId).mockRejectedValue(
      new ApiError(409, { error: 'tmdb_id_conflict' }),
    );
    await renderManage(user);

    await openIdentifyPanel(user);
    await searchFor(user, 'Abbott');
    await user.click(screen.getByRole('button', { name: /^Identify as/ }));

    expect(await screen.findByText('Another title in your library already has that match.')).toBeInTheDocument();
  });

  it('explains when the metadata provider is not configured', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(detailFixture({ tmdbId: null }));
    vi.mocked(api.tvMetadataSearch).mockRejectedValue(
      new ApiError(503, { error: 'provider_not_configured' }),
    );
    await renderManage(user);

    await openIdentifyPanel(user);
    await searchFor(user, 'Abbott');

    expect(
      await screen.findByText(/^TMDB is not set up on this server/),
    ).toBeInTheDocument();
  });

  it('reports when the search has no matches', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvSeriesSummary).mockResolvedValue(detailFixture({ tmdbId: null }));
    await renderManage(user);

    await openIdentifyPanel(user);
    await searchFor(user, 'zzz');

    expect(await screen.findByText('No matches. Try a different spelling.')).toBeInTheDocument();
  });
});

describe('TV series replace-match flow (issue #132)', () => {
  it('offers replace on matched series and names the current match', async () => {
    const user = userEvent.setup();
    await renderManage(user);

    const trigger = await screen.findByRole('button', { name: 'Replace match' });
    await user.click(trigger);
    expect(screen.getByRole('heading', { name: 'Choose the right match' })).toBeInTheDocument();
    expect(detailOf('TMDB')).toHaveTextContent('Matched, ID 97727');
  });

  it('hides the replace control from non-admin users', async () => {
    const user = userEvent.setup();
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    await renderManage(user, 'Details');

    await screen.findByRole('heading', { name: 'Inside Job' });
    expect(screen.queryByRole('button', { name: 'Replace match' })).not.toBeInTheDocument();
  });

  it('replaces a wrong match after an explicit confirmation', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    vi.mocked(api.identifySeriesTmdbId).mockResolvedValue({
      seriesId: 'series-1',
      tmdbId: 1234,
      purged: 2,
      retained: 1,
    });
    await renderManage(user);

    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Abbott');
    await user.click(screen.getByRole('button', { name: /^Use this/ }));

    // The confirmation names the new match and what goes, and nothing happens before it.
    expect(confirmation()).toHaveTextContent(
      'Replace the match with Abbott Elementary, 2021? Episodes from the old match that have no file are removed.',
    );
    expect(confirmation()).toHaveFocus();
    expect(api.identifySeriesTmdbId).not.toHaveBeenCalled();

    await user.click(confirmButton());
    await vi.waitFor(() => {
      expect(api.identifySeriesTmdbId).toHaveBeenCalledWith('series-1', 1234, true);
    });
    expect(
      await screen.findByText(
        'Match saved. New details arrive with the next metadata refresh. Removed 2 episodes from the old match. Kept 1 episode with files.',
      ),
    ).toBeInTheDocument();
    // Discover shows whether the library has a title, by its match.
    await waitFor(() => expect(api.discoverTitle).toHaveBeenCalledTimes(2));
  });

  it('canceling the confirmation fires no mutation', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    await renderManage(user);

    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Abbott');
    await user.click(screen.getByRole('button', { name: /^Use this/ }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Use this/ })).toHaveFocus();
    expect(api.identifySeriesTmdbId).not.toHaveBeenCalled();
  });

  it('stays silent when a replacement changed no episodes', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    await renderManage(user);

    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Abbott');
    await user.click(screen.getByRole('button', { name: /^Use this/ }));
    await user.click(confirmButton());

    await vi.waitFor(() => {
      expect(api.identifySeriesTmdbId).toHaveBeenCalledWith('series-1', 1234, true);
    });
    expect(screen.queryByText(/from the old match\./)).not.toBeInTheDocument();
  });

  it('surfaces replacement conflicts and keeps the panel open', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvMetadataSearch).mockResolvedValue([HIT]);
    vi.mocked(api.identifySeriesTmdbId).mockRejectedValue(
      new ApiError(409, { error: 'tmdb_id_conflict' }),
    );
    await renderManage(user);

    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await searchFor(user, 'Abbott');
    await user.click(screen.getByRole('button', { name: /^Use this/ }));
    await user.click(confirmButton());

    expect(
      await screen.findByText('Another title in your library already has that match.'),
    ).toBeInTheDocument();
    // The panel stays open so the user can pick another hit or cancel.
    expect(confirmButton()).toBeInTheDocument();
  });
});

describe('release search panel (issue #140)', () => {
  it('searches with the prefilled series title and renders the results', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvReleasesSearch).mockResolvedValue({
      results: [
        {
          title: 'Inside.Job.S01E02.1080p.Web-DD',
          size: 356517240,
          seeders: 23,
          leechers: null,
          downloadUrl: 'https://fixture.example/dl/a.torrent',
          guid: 'hash-a1',
          category: 5040,
        },
        {
          title: 'Inside.Job.S01E02.NZBGroup',
          size: null,
          seeders: null,
          leechers: null,
          downloadUrl: 'https://fixture.example/dl/b.nzb',
          guid: null,
          category: null,
        },
      ],
      errors: [{ indexerId: 'ix-1', code: 'rate_limited' }],
    });
    await renderManage(user);

    // The query starts as the series title; searching uses it as-is.
    const input = await screen.findByRole('searchbox', { name: 'Search releases' });
    expect(input).toHaveValue('Inside Job');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.tvReleasesSearch).toHaveBeenCalledWith('Inside Job', expect.any(String));
    expect(await screen.findByText('Inside.Job.S01E02.1080p.Web-DD')).toBeInTheDocument();
    expect(screen.getByText('340.0 MB · 23 seeders · category 5040')).toBeInTheDocument();
    // Usenet has no seeders, and this feed gave no size.
    expect(screen.getByText('Unknown size')).toBeInTheDocument();
    const downloadLinks = screen.getAllByRole('link', { name: /^Download / });
    expect(downloadLinks).toHaveLength(2);
    expect(downloadLinks[0]).toHaveAttribute('href', 'https://fixture.example/dl/a.torrent');
    expect(screen.getByText('1 indexer didn’t answer, so some releases may be missing.')).toBeInTheDocument();
  });

  it('edits the query before searching for a specific episode', async () => {
    const user = userEvent.setup();
    await renderManage(user);

    const input = await screen.findByRole('searchbox', { name: 'Search releases' });
    await user.clear(input);
    await user.type(input, 'Inside Job S01E02');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.tvReleasesSearch).toHaveBeenCalledWith('Inside Job S01E02', expect.any(String));
    expect(await screen.findByText('No releases found.')).toBeInTheDocument();
  });

  it('surfaces the unconfigured-indexer state', async () => {
    const user = userEvent.setup();
    vi.mocked(api.tvReleasesSearch).mockRejectedValue(
      new ApiError(503, { error: 'indexer_search_unavailable' }),
    );
    await renderManage(user);

    await user.click(await screen.findByRole('button', { name: 'Search releases' }));
    expect(
      await screen.findByText(/^There are no indexers to search/),
    ).toBeInTheDocument();
  });
});