// Regression tests for #279: the settings managers seed their edit form's
// state from the edited row once (useState initializers), so clicking Edit on
// a second row without cancelling kept the first row's values — and Save then
// wrote them under the second row's id. Each form is keyed on the edited row
// id so switching targets remounts it; these tests pin that for all five
// managers the audit flagged: media servers, indexers, download clients, root
// folders and quality profiles.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { MediaServersManager } from './MediaServersManager';
import { IndexersManager } from './IndexersManager';
import { DownloadClientsManager } from './DownloadClientsManager';
import { MediaFolders } from './MediaFolders';
import { QualityProfilesManager } from './QualityProfilesManager';
import { UsersManager } from './UsersManager';
import { FlareSolverrSettings } from './FlareSolverrSettings';
import { TV_QUALITY_PROFILES } from './module-config';
import { ApiError, api } from '../../lib/api';
import type {
  DownloadAcquisitionDefaults,
  DownloadClientDto,
  IndexerDto,
  MediaServerDto,
  RootFolderDto,
  TvQualityProfileDto,
} from '@mediarr/shared';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    api: {
      mediaServers: vi.fn(),
      updateMediaServer: vi.fn(),
      indexers: vi.fn(),
      indexerDefinitions: vi.fn(),
      indexerSolver: vi.fn(),
      updateIndexerSolver: vi.fn(),
      updateIndexer: vi.fn(),
      downloadClients: vi.fn(),
      downloadClientDefaults: vi.fn(),
      updateDownloadClient: vi.fn(),
      rootFolders: vi.fn(),
      libraries: vi.fn(),
      libraryScans: vi.fn(),
      updateRootFolder: vi.fn(),
      qualityProfiles: vi.fn(),
      updateQualityProfile: vi.fn(),
      users: vi.fn(),
      createUser: vi.fn(),
    },
  };
});

// The redesigned managers gate their rows and forms on an admin session,
// so the mock has to carry one (vi.hoisted: the factory runs before this
// module's own consts).
const { ADMIN_USER } = vi.hoisted(() => ({
  ADMIN_USER: {
    id: 'u1',
    username: 'admin',
    role: 'admin' as const,
    createdAt: '2026-12-18T00:00:00.000Z',
  },
}));

vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: ADMIN_USER }) }));

const TS = '2026-12-18T00:00:00.000Z';

const SERVER_A: MediaServerDto = {
  id: 'srv-a',
  name: 'Alpha',
  type: 'plex',
  url: 'http://alpha.local:32400',
  createdAt: TS,
  health: null,
};
const SERVER_B: MediaServerDto = {
  id: 'srv-b',
  name: 'Beta',
  type: 'jellyfin',
  url: 'http://beta.local:8096',
  createdAt: TS,
  health: null,
};

const INDEXER_A: IndexerDto = {
  id: 'idx-a',
  name: 'Alpha',
  protocol: 'torznab',
  definition: null,
  baseUrl: 'https://alpha.example.org/api',
  categories: [5040],
  enabled: true,
  createdAt: TS,
  health: null,
};
// A different protocol on purpose: the stale form would keep Alpha's
// Torznab shape (base URL, categories) instead of Beta's feed shape.
const INDEXER_B: IndexerDto = {
  id: 'idx-b',
  name: 'Beta',
  protocol: 'rss',
  definition: null,
  baseUrl: 'https://beta.example.org/rss',
  categories: [],
  enabled: true,
  createdAt: TS,
  health: null,
};

const CLIENT_A: DownloadClientDto = {
  id: 'dl-a',
  name: 'Alpha',
  type: 'transmission',
  url: 'http://alpha.local:9091',
  username: null,
  createdAt: TS,
  health: null,
  seedRatioLimit: 2,
  seedLimitMinutes: null,
  // Alpha carries one remote path mapping, Beta none — the mapping rows
  // re-seed from the stored row just like the seed limits do (#279 pattern).
  remotePathMappings: [{ clientPath: '/downloads', serverPath: '/data/torrents' }],
};
// Both seed limits differ on purpose — they re-seed from the stored row, so
// the stale form would carry Alpha's ratio into Beta's minutes field.
const CLIENT_B: DownloadClientDto = {
  id: 'dl-b',
  name: 'Beta',
  type: 'qbittorrent',
  url: 'http://beta.local:8080',
  username: null,
  createdAt: TS,
  health: null,
  seedRatioLimit: null,
  seedLimitMinutes: 300,
  remotePathMappings: [],
};

const DEFAULTS: DownloadAcquisitionDefaults = {
  defaultClients: { tv: null, movies: null, music: null, books: null, audiobooks: null },
  categories: {
    tv: 'tv',
    movies: 'movies',
    music: 'music',
    books: 'books',
    audiobooks: 'audiobooks',
  },
};

const FOLDER_A: RootFolderDto = {
  id: 'rf-a',
  moduleId: 'tv',
  path: '/media/tv-a',
  createdAt: TS,
  state: 'writable',
  checkedAt: TS,
};
const FOLDER_B: RootFolderDto = {
  id: 'rf-b',
  moduleId: 'movies',
  path: '/media/movies-b',
  createdAt: TS,
  state: 'writable',
  checkedAt: TS,
};

const PROFILE_A: TvQualityProfileDto = {
  id: 'qp-a',
  name: 'Alpha HD',
  isDefault: false,
  qualities: [{ resolution: '1080p', source: 'web' }],
  upgradeAllowed: true,
  createdAt: TS,
};
const PROFILE_B: TvQualityProfileDto = {
  id: 'qp-b',
  name: 'Beta UHD',
  isDefault: false,
  qualities: [{ resolution: '2160p', source: 'web' }],
  upgradeAllowed: false,
  createdAt: TS,
};
// Two qualities, so the row buttons have something to reorder and remove.
const PROFILE_MULTI: TvQualityProfileDto = {
  id: 'qp-multi',
  name: 'Mixed',
  isDefault: false,
  qualities: [
    { resolution: '1080p', source: 'web' },
    { resolution: '720p', source: 'hdtv' },
  ],
  upgradeAllowed: true,
  createdAt: TS,
};

type UserEvent = ReturnType<typeof userEvent.setup>;

function renderManager(manager: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{manager}</MemoryRouter>
    </QueryClientProvider>,
  );
}

/** findAllByRole returns a plain array; the guard narrows the undefined a
 *  positional read can yield and fails loudly instead of clicking nothing. */
function rowItem<T>(items: readonly T[], index: number): T {
  const item = items.at(index);
  if (item === undefined) {
    throw new Error(`expected element ${index}, found ${items.length} matches`);
  }
  return item;
}

/** Clicks the Edit button of the row at `index` (rows render in list order;
 *  the Indexers section's FlareSolverr row sorts after the indexers, so its
 *  Edit button never lands at an index these tests click). */
async function clickRowEdit(user: UserEvent, index: number): Promise<void> {
  // Wait for the media rows: the queries settle at different times, and
  // counting Edit buttons before they land catches the solver row alone.
  await waitFor(() =>
    expect(screen.queryAllByRole('button', { name: /^Edit/ }).length).toBeGreaterThanOrEqual(2),
  );
  await user.click(rowItem(screen.getAllByRole('button', { name: /^Edit/ }), index));
}

beforeEach(() => {
  vi.mocked(api.mediaServers).mockReset();
  vi.mocked(api.updateMediaServer).mockReset();
  vi.mocked(api.indexers).mockReset();
  vi.mocked(api.indexerDefinitions).mockReset();
  vi.mocked(api.indexerSolver).mockReset();
  vi.mocked(api.updateIndexerSolver).mockReset();
  vi.mocked(api.updateIndexer).mockReset();
  vi.mocked(api.downloadClients).mockReset();
  vi.mocked(api.downloadClientDefaults).mockReset();
  vi.mocked(api.updateDownloadClient).mockReset();
  vi.mocked(api.rootFolders).mockReset();
  vi.mocked(api.libraries).mockReset();
  vi.mocked(api.libraryScans).mockResolvedValue({ scans: [] });
  vi.mocked(api.updateRootFolder).mockReset();
  vi.mocked(api.qualityProfiles).mockReset();
  vi.mocked(api.updateQualityProfile).mockReset();
  vi.mocked(api.users).mockReset();
  vi.mocked(api.createUser).mockReset();
  // The solver row is part of the Indexers section; render it disabled so its
  // own Edit button is on the page like it is in the app.
  vi.mocked(api.indexerSolver).mockResolvedValue({ url: null });
});

describe('settings manager edit forms (#279)', () => {
  it('re-seeds and saves the switched-to row for media servers', async () => {
    const user = userEvent.setup();
    vi.mocked(api.mediaServers).mockResolvedValue([SERVER_A, SERVER_B]);
    vi.mocked(api.updateMediaServer).mockResolvedValue(SERVER_B);
    renderManager(<MediaServersManager />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Name')).toHaveValue('Alpha');

    // The bug: the heading says "Edit Beta" while the fields keep Alpha.
    await clickRowEdit(user, 1);
    expect(await screen.findByRole('heading', { name: 'Edit Beta' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Beta');
    expect(screen.getByLabelText('URL')).toHaveValue(SERVER_B.url);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    // The form closing on success proves the mutation resolved.
    expect(await screen.findByRole('button', { name: 'Add media server' })).toBeInTheDocument();
    expect(vi.mocked(api.updateMediaServer)).toHaveBeenCalledWith(
      'srv-b',
      expect.objectContaining({ name: 'Beta', type: 'jellyfin', url: SERVER_B.url }),
    );
  });

  it('re-seeds and saves the switched-to row for indexers', async () => {
    const user = userEvent.setup();
    vi.mocked(api.indexers).mockResolvedValue([INDEXER_A, INDEXER_B]);
    vi.mocked(api.indexerDefinitions).mockResolvedValue([]);
    vi.mocked(api.updateIndexer).mockResolvedValue(INDEXER_B);
    renderManager(<IndexersManager />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Name')).toHaveValue('Alpha');
    expect(screen.getByLabelText('Base URL')).toHaveValue(INDEXER_A.baseUrl);

    await clickRowEdit(user, 1);
    expect(await screen.findByRole('heading', { name: 'Edit Beta' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Beta');
    // Beta is an RSS feed: the form re-seeds to the feed shape, not Alpha's
    // Torznab fields.
    expect(screen.getByLabelText('Feed URL')).toHaveValue(INDEXER_B.baseUrl);
    expect(screen.queryByLabelText('Base URL')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Add indexer' })).toBeInTheDocument();
    expect(vi.mocked(api.updateIndexer)).toHaveBeenCalledWith('idx-b', {
      name: 'Beta',
      protocol: 'rss',
      baseUrl: INDEXER_B.baseUrl,
      categories: [],
      enabled: true,
    });
  });

  it('re-seeds and saves the switched-to row for download clients', async () => {
    const user = userEvent.setup();
    vi.mocked(api.downloadClients).mockResolvedValue([CLIENT_A, CLIENT_B]);
    vi.mocked(api.downloadClientDefaults).mockResolvedValue(DEFAULTS);
    vi.mocked(api.updateDownloadClient).mockResolvedValue(CLIENT_B);
    renderManager(<DownloadClientsManager />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Name')).toHaveValue('Alpha');
    // jest-dom reads type=number inputs numerically (empty as null).
    expect(screen.getByLabelText('Seed ratio limit')).toHaveValue(2);
    expect(screen.getByLabelText('Client path 1')).toHaveValue('/downloads');
    expect(screen.getByLabelText('Server path 1')).toHaveValue('/data/torrents');

    await clickRowEdit(user, 1);
    expect(await screen.findByRole('heading', { name: 'Edit Beta' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Beta');
    // Beta's limits replace Alpha's: empty ratio field, 300 minutes.
    expect(screen.getByLabelText('Seed ratio limit')).toHaveValue(null);
    // Named for what it limits: idle time, not total seeding time (#284).
    expect(screen.getByLabelText('Idle-seeding limit (minutes)')).toHaveValue(300);
    expect(screen.getByText('Seed limits: 300 min idle')).toBeInTheDocument();
    // Beta has no mappings: its rows replace Alpha's, not merge into them.
    expect(screen.queryByLabelText('Client path 1')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByRole('button', { name: 'Add download client' }),
    ).toBeInTheDocument();
    expect(vi.mocked(api.updateDownloadClient)).toHaveBeenCalledWith('dl-b', {
      name: 'Beta',
      type: 'qbittorrent',
      url: CLIENT_B.url,
      seedRatioLimit: null,
      seedLimitMinutes: 300,
      remotePathMappings: [],
    });
  });

  it('edits remote path mappings and saves them as the full replacement list', async () => {
    const user = userEvent.setup();
    vi.mocked(api.downloadClients).mockResolvedValue([CLIENT_A, CLIENT_B]);
    vi.mocked(api.downloadClientDefaults).mockResolvedValue(DEFAULTS);
    vi.mocked(api.updateDownloadClient).mockResolvedValue(CLIENT_A);
    renderManager(<DownloadClientsManager />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Client path 1')).toHaveValue('/downloads');

    await user.click(screen.getByRole('button', { name: 'Add mapping' }));
    await user.type(screen.getByLabelText('Client path 2'), '/media');
    await user.type(screen.getByLabelText('Server path 2'), '/srv/media');

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByRole('button', { name: 'Add download client' }),
    ).toBeInTheDocument();
    expect(vi.mocked(api.updateDownloadClient)).toHaveBeenCalledWith('dl-a', {
      name: 'Alpha',
      type: 'transmission',
      url: CLIENT_A.url,
      seedRatioLimit: 2,
      seedLimitMinutes: null,
      remotePathMappings: [
        { clientPath: '/downloads', serverPath: '/data/torrents' },
        { clientPath: '/media', serverPath: '/srv/media' },
      ],
    });
  });

  it('refuses a half-filled mapping row before saving', async () => {
    const user = userEvent.setup();
    vi.mocked(api.downloadClients).mockResolvedValue([CLIENT_A, CLIENT_B]);
    vi.mocked(api.downloadClientDefaults).mockResolvedValue(DEFAULTS);
    renderManager(<DownloadClientsManager />);

    await clickRowEdit(user, 1);
    await user.click(screen.getByRole('button', { name: 'Add mapping' }));
    await user.type(screen.getByLabelText('Client path 1'), '/downloads');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'Every remote path mapping needs both a client path and a server path.',
      ),
    ).toBeInTheDocument();
    expect(vi.mocked(api.updateDownloadClient)).not.toHaveBeenCalled();
  });

  it('re-seeds and saves the switched-to row for root folders', async () => {
    const user = userEvent.setup();
    vi.mocked(api.rootFolders).mockResolvedValue([FOLDER_A, FOLDER_B]);
    vi.mocked(api.libraries).mockResolvedValue([]);
    vi.mocked(api.updateRootFolder).mockResolvedValue(FOLDER_B);
    renderManager(<MediaFolders />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Path')).toHaveValue('/media/tv-a');

    await clickRowEdit(user, 1);
    expect(await screen.findByRole('heading', { name: 'Edit media folder' })).toBeInTheDocument();
    expect(screen.getByLabelText('Media type')).toHaveValue('movies');
    expect(screen.getByLabelText('Path')).toHaveValue('/media/movies-b');

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Add media folder' })).toBeInTheDocument();
    expect(vi.mocked(api.updateRootFolder)).toHaveBeenCalledWith('rf-b', {
      moduleId: 'movies',
      path: '/media/movies-b',
    });
  });

  it('re-seeds and saves the switched-to row for quality profiles', async () => {
    const user = userEvent.setup();
    vi.mocked(api.qualityProfiles).mockResolvedValue([PROFILE_A, PROFILE_B]);
    vi.mocked(api.updateQualityProfile).mockResolvedValue(PROFILE_B);
    renderManager(<QualityProfilesManager config={TV_QUALITY_PROFILES} />);

    await clickRowEdit(user, 0);
    expect(screen.getByLabelText('Name')).toHaveValue('Alpha HD');

    await clickRowEdit(user, 1);
    expect(await screen.findByRole('heading', { name: 'Edit Beta UHD' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Beta UHD');
    // Beta disallows upgrades; the stale form would keep Alpha's switch on.
    expect(
      screen.getByRole('switch', { name: 'Upgrade when a better version appears' }),
    ).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByRole('button', { name: 'Add profile' }),
    ).toBeInTheDocument();
    expect(vi.mocked(api.updateQualityProfile)).toHaveBeenCalledWith('qp-b', {
      name: 'Beta UHD',
      qualities: [{ resolution: '2160p', source: 'web' }],
      upgradeAllowed: false,
    });
  });

  // A failed save keeps its error in the form that owns it. The dialog is
  // modal, so another row cannot be opened while the save is in flight —
  // there is no remount to drop the mutate() callbacks the way the old
  // inline form allowed, so the error simply has to stay where it was raised.
  it.each([
    {
      name: 'media servers',
      manager: <MediaServersManager />,
      arrange: (save: Promise<never>) => {
        vi.mocked(api.mediaServers).mockResolvedValue([SERVER_A, SERVER_B]);
        vi.mocked(api.updateMediaServer).mockReturnValue(save);
      },
    },
    {
      name: 'indexers',
      manager: <IndexersManager />,
      arrange: (save: Promise<never>) => {
        vi.mocked(api.indexers).mockResolvedValue([INDEXER_A, INDEXER_B]);
        vi.mocked(api.indexerDefinitions).mockResolvedValue([]);
        vi.mocked(api.updateIndexer).mockReturnValue(save);
      },
    },
    {
      name: 'download clients',
      manager: <DownloadClientsManager />,
      arrange: (save: Promise<never>) => {
        vi.mocked(api.downloadClients).mockResolvedValue([CLIENT_A, CLIENT_B]);
        vi.mocked(api.downloadClientDefaults).mockResolvedValue(DEFAULTS);
        vi.mocked(api.updateDownloadClient).mockReturnValue(save);
      },
    },
    {
      name: 'root folders',
      manager: <MediaFolders />,
      arrange: (save: Promise<never>) => {
        vi.mocked(api.rootFolders).mockResolvedValue([FOLDER_A, FOLDER_B]);
        vi.mocked(api.libraries).mockResolvedValue([]);
        vi.mocked(api.updateRootFolder).mockReturnValue(save);
      },
    },
    {
      name: 'quality profiles',
      manager: <QualityProfilesManager config={TV_QUALITY_PROFILES} />,
      arrange: (save: Promise<never>) => {
        vi.mocked(api.qualityProfiles).mockResolvedValue([PROFILE_A, PROFILE_B]);
        vi.mocked(api.updateQualityProfile).mockReturnValue(save);
      },
    },
  ])('keeps a failed in-flight save visible for $name', async ({ manager, arrange }) => {
    const user = userEvent.setup();
    let failSave: (error: Error) => void = () => {};
    arrange(
      new Promise<never>((_resolve, reject) => {
        failSave = reject;
      }),
    );
    renderManager(manager);

    await clickRowEdit(user, 0);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());

    failSave(new Error('save failed'));
    expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
    // Settled: the form is still up for a retry and the rows are usable.
    for (const button of screen.getAllByRole('button', { name: /^Edit/ })) {
      expect(button).toBeEnabled();
    }
  });
});

describe('settings manager focus (#392)', () => {
  beforeEach(() => {
    vi.mocked(api.mediaServers).mockResolvedValue([SERVER_A, SERVER_B]);
    vi.mocked(api.updateMediaServer).mockResolvedValue(SERVER_A);
    vi.mocked(api.indexers).mockResolvedValue([INDEXER_A, INDEXER_B]);
    vi.mocked(api.indexerDefinitions).mockResolvedValue([]);
    vi.mocked(api.updateIndexer).mockResolvedValue(INDEXER_A);
    vi.mocked(api.downloadClients).mockResolvedValue([CLIENT_A, CLIENT_B]);
    vi.mocked(api.downloadClientDefaults).mockResolvedValue(DEFAULTS);
    vi.mocked(api.updateDownloadClient).mockResolvedValue(CLIENT_A);
    vi.mocked(api.rootFolders).mockResolvedValue([FOLDER_A, FOLDER_B]);
    vi.mocked(api.libraries).mockResolvedValue([]);
    vi.mocked(api.updateRootFolder).mockResolvedValue(FOLDER_A);
    vi.mocked(api.qualityProfiles).mockResolvedValue([PROFILE_A, PROFILE_B]);
    vi.mocked(api.updateQualityProfile).mockResolvedValue(PROFILE_A);
    vi.mocked(api.users).mockResolvedValue([]);
    vi.mocked(api.createUser).mockResolvedValue({
      id: 'u-1',
      username: 'sam',
      role: 'user',
      createdAt: TS,
    });
  });

  const EDITABLE = [
    { name: 'media servers', manager: <MediaServersManager />, add: 'Add media server', field: 'Name' },
    { name: 'indexers', manager: <IndexersManager />, add: 'Add indexer', field: 'Name' },
    { name: 'download clients', manager: <DownloadClientsManager />, add: 'Add download client', field: 'Name' },
    { name: 'root folders', manager: <MediaFolders />, add: 'Add media folder', field: 'Media type' },
    {
      name: 'quality profiles',
      manager: <QualityProfilesManager config={TV_QUALITY_PROFILES} />,
      add: 'Add profile',
      field: 'Name',
    },
  ];

  it.each([
    ...EDITABLE,
    { name: 'users', manager: <UsersManager />, add: 'Add user', field: 'Username' },
  ])('moves into the add form and back for $name', async ({ manager, add, field }) => {
    const user = userEvent.setup();
    renderManager(manager);

    await user.click(await screen.findByRole('button', { name: add }));
    expect(screen.getByLabelText(field)).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: add })).toHaveFocus();
  });

  it.each(EDITABLE)(
    'follows Edit from row to row and returns to it for $name',
    async ({ manager, field }) => {
      const user = userEvent.setup();
      renderManager(manager);

      await clickRowEdit(user, 1);
      expect(screen.getByLabelText(field)).toHaveFocus();
      await clickRowEdit(user, 0);
      expect(screen.getByLabelText(field)).toHaveFocus();

      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(rowItem(screen.getAllByRole('button', { name: /^Edit/ }), 0)).toHaveFocus();

      // Edit is disabled while the save settles, so focus has to wait for it.
      await clickRowEdit(user, 0);
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(rowItem(screen.getAllByRole('button', { name: /^Edit/ }), 0)).toHaveFocus(),
      );
    },
  );

  it('returns to the add button when the edited row is gone', async () => {
    const user = userEvent.setup();
    vi.mocked(api.rootFolders).mockResolvedValueOnce([FOLDER_A, FOLDER_B]).mockResolvedValue([FOLDER_B]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <MediaFolders />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await clickRowEdit(user, 0);
    await client.invalidateQueries({ queryKey: ['root-folders'] });
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^Edit/ })).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Add media folder' })).toHaveFocus();
  });

  it('stays in the form when the save fails, and announces why (#391)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.updateRootFolder).mockRejectedValue(new ApiError(500, { error: 'internal' }));
    renderManager(<MediaFolders />);

    await clickRowEdit(user, 0);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByLabelText('Path')).toBeInTheDocument();
  });
});

describe('media folder states (#604)', () => {
  it('says what does not work in a folder, and nothing about one that is fine', async () => {
    vi.mocked(api.rootFolders).mockResolvedValue([
      { ...FOLDER_A, state: 'read_only' },
      FOLDER_B,
    ]);
    vi.mocked(api.libraries).mockResolvedValue([]);
    renderManager(<MediaFolders />);
    expect(await screen.findByText(/^Read-only: files can be scanned and played/)).toBeVisible();
    expect(screen.getAllByText(/^(Read-only|Not found|No answer|Not checked)/)).toHaveLength(1);
  });
});

describe('the unsaved-changes guard covers every form edit (#598 review)', () => {
  // The row's Up/Down/Remove buttons, the grid cells and the mapping buttons
  // change the form without firing its input event, so the guard used to read
  // a pristine form and drop the edits on Escape.
  it('asks before discarding qualities reordered or removed with the row buttons', async () => {
    const user = userEvent.setup();
    vi.mocked(api.qualityProfiles).mockResolvedValue([PROFILE_MULTI]);
    vi.mocked(api.updateQualityProfile).mockResolvedValue(PROFILE_MULTI);
    renderManager(<QualityProfilesManager config={TV_QUALITY_PROFILES} />);

    await user.click(await screen.findByRole('button', { name: /^Edit/ }));
    // The short text stays on the button; the full name is the accessible
    // one, so a screen reader hears which row it moves (#598 review).
    const down = screen.getByRole('button', { name: 'Move 1080p · web down' });
    expect(down).toHaveTextContent('Down');
    await user.click(down);
    await user.click(screen.getByRole('button', { name: 'Remove 1080p · web' }));

    await user.keyboard('{Escape}');
    expect(
      await screen.findByRole('heading', { name: 'Discard changes?' }),
    ).toBeInTheDocument();
    // The edit dialog is still up behind the question.
    expect(screen.getByRole('heading', { name: 'Edit Mixed' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(
      screen.queryByRole('heading', { name: 'Discard changes?' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Edit Mixed' })).toBeInTheDocument();
  });

  it('keeps the focus in the list as rows are moved and removed (#599)', async () => {
    const user = userEvent.setup();
    vi.mocked(api.qualityProfiles).mockResolvedValue([PROFILE_MULTI]);
    renderManager(<QualityProfilesManager config={TV_QUALITY_PROFILES} />);
    await user.click(await screen.findByRole('button', { name: /^Edit/ }));
    const buttons = (name: RegExp) => screen.queryAllByRole('button', { name });
    const count = buttons(/^Remove /).length;

    // Now the last row, whose Down is off: its Up takes the focus.
    for (let i = 1; i < count; i += 1) {
      await user.click(rowItem(buttons(/^Move .* down$/), i - 1));
    }
    expect(rowItem(buttons(/^Move .* up$/), count - 1)).toHaveFocus();

    await user.click(rowItem(buttons(/^Remove /), 0));
    expect(rowItem(buttons(/^Remove /), 0)).toHaveFocus();
    // Past the last row it is the row before.
    for (let left = count - 1; left > 1; left -= 1) {
      await user.click(rowItem(buttons(/^Remove /), left - 1));
      expect(rowItem(buttons(/^Remove /), left - 2)).toHaveFocus();
    }
    await user.keyboard('{Enter}');
    expect(rowItem(buttons(/^Allow /), 0)).toHaveFocus();
  });

  it('asks before discarding a quality added from the resolution grid', async () => {
    const user = userEvent.setup();
    vi.mocked(api.qualityProfiles).mockResolvedValue([PROFILE_MULTI]);
    renderManager(<QualityProfilesManager config={TV_QUALITY_PROFILES} />);

    await user.click(await screen.findByRole('button', { name: 'Add profile' }));
    // The design's grid (docs/design/settings-tv.webp): a click allows the
    // pair and shows its rank; a second click takes it back out.
    const cell = screen.getByRole('button', { name: 'Allow 2160p · bluray' });
    expect(cell).toHaveTextContent('+');
    await user.click(cell);
    expect(
      screen.getByRole('button', { name: 'Allowed 2160p · bluray at number 1' }),
    ).toHaveTextContent('1');
    expect(screen.getByText('1. 2160p · bluray')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(
      await screen.findByRole('heading', { name: 'Discard changes?' }),
    ).toBeInTheDocument();
  });

  it('asks before discarding a removed path mapping', async () => {
    const user = userEvent.setup();
    vi.mocked(api.downloadClients).mockResolvedValue([CLIENT_A, CLIENT_B]);
    vi.mocked(api.downloadClientDefaults).mockResolvedValue(DEFAULTS);
    renderManager(<DownloadClientsManager />);

    await clickRowEdit(user, 0);
    const remove = screen.getByRole('button', { name: 'Remove mapping 1' });
    expect(remove).toHaveTextContent('Remove');
    await user.click(remove);

    await user.keyboard('{Escape}');
    expect(
      await screen.findByRole('heading', { name: 'Discard changes?' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Edit Alpha' })).toBeInTheDocument();
  });

  // The refresh hangs on the mutation, not on the form's mutate() callback:
  // a dialog discarded mid-save used to leave the list stale until reload.
  it('keeps the dialog up and refreshes the list when a save is in flight', async () => {
    const user = userEvent.setup();
    vi.mocked(api.rootFolders).mockResolvedValue([FOLDER_A]);
    vi.mocked(api.libraries).mockResolvedValue([]);
    let finishSave: (folder: RootFolderDto) => void = () => {};
    vi.mocked(api.updateRootFolder).mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      }),
    );
    renderManager(<MediaFolders />);

    await user.click(await screen.findByRole('button', { name: /^Edit/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled(),
    );

    // Nothing closes while the save is in flight.
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'Edit media folder' })).toBeInTheDocument();

    // The list follows the save and the dialog closes with it: the refetch
    // lands on the new row without a manual reload.
    vi.mocked(api.rootFolders).mockResolvedValue([{ ...FOLDER_A, path: '/media/tv-new' }]);
    await act(async () => {
      finishSave({ ...FOLDER_A, path: '/media/tv-new' });
    });
    expect(await screen.findByText('/media/tv-new')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Add media folder' }),
    ).toBeInTheDocument();
  });

  // The solver dialog followed the same rule: its refresh used to ride on
  // the parent's onSaved callback, which a mid-save discard dropped with it.
  it('keeps the solver dialog up and refreshes the row when a save is in flight', async () => {
    const user = userEvent.setup();
    let finishSave: (result: { url: string | null }) => void = () => {};
    vi.mocked(api.updateIndexerSolver).mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      }),
    );
    renderManager(<FlareSolverrSettings />);

    await user.click(await screen.findByRole('button', { name: /^Edit/ }));
    await user.type(screen.getByLabelText('Solver URL'), 'http://flaresolverr:8191');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled(),
    );

    // Nothing closes while the save is in flight.
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'Edit solver' })).toBeInTheDocument();

    // The row follows the save and the dialog closes with it.
    vi.mocked(api.indexerSolver).mockResolvedValue({ url: 'http://flaresolverr:8191' });
    await act(async () => {
      finishSave({ url: 'http://flaresolverr:8191' });
    });
    expect(
      await screen.findByText('Currently configured: http://flaresolverr:8191'),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^Edit/ })).toBeInTheDocument();
  });
});
