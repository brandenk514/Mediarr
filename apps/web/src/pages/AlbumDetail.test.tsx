import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AlbumDetail from './AlbumDetail';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type { MusicAlbumDetailDto, MusicAlbumTrackDto, MusicGrabDto, UserDto } from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      musicAlbumDetail: vi.fn(),
      musicReleasesSearch: vi.fn(),
      musicGrabRelease: vi.fn(),
      musicGrabs: vi.fn(),
      setAlbumMonitored: vi.fn(),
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

function trackDto(overrides: Partial<MusicAlbumTrackDto> = {}): MusicAlbumTrackDto {
  return {
    id: 'track-1',
    albumId: 'album-1',
    discNumber: 1,
    trackNumber: 1,
    title: 'Love Me Do',
    durationMs: 124_000,
    isrc: null,
    mediaItemId: 'mi-2',
    filePath: '/data/media/music/album/01 - Love Me Do.flac',
    quality: { format: 'flac', bitrateKbps: null, gradedFrom: 'filename' },
    canPlay: false,
    ...overrides,
  };
}

function detailFixture(
  overrides: Partial<MusicAlbumDetailDto> = {},
): MusicAlbumDetailDto {
  return {
    album: {
      id: 'album-1',
      artistId: 'artist-1',
      title: 'Please Please Me',
      releaseMbid: '4d5b1d6f-9d3a-4d31-8d5e-31a5b8f0c2b1',
      releaseGroupId: 'f705d323-0008-45e0-b631-f41f3e7189de',
      year: 1963,
      monitored: true,
      mediaItemId: 'mi-1',
      artworkUrl: null,
      quality: null,
      createdAt: '2026-12-15T00:00:00.000Z',
    },
    artistName: 'The Beatels',
    qualityProfileName: null,
    tracks: [trackDto()],
    ...overrides,
  };
}

const GRAB_RELEASE_TITLE = 'The Beatels - Please Please Me (1963) [FLAC]';
const GRAB_MAGNET =
  'magnet:?xt=urn:btih:ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12&tr=http://tracker.example/announce';

function grabDto(overrides: Partial<MusicGrabDto> = {}): MusicGrabDto {
  return {
    id: 'grab-1',
    albumId: 'album-1',
    title: GRAB_RELEASE_TITLE,
    downloadUrl: GRAB_MAGNET,
    guid: 'guid-1',
    size: 204800,
    seeders: 4,
    category: 3010,
    clientId: 'client-1',
    clientName: 'Home Transmission',
    torrentId: 'torrent-1',
    status: 'sent',
    reason: null,
    rootFolderId: null,
    createdAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function renderDetail(user: UserDto = ADMIN) {
  vi.mocked(api.me).mockResolvedValue({ user });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onUnknown = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/music/albums/album-1']}>
          <Routes>
            <Route path="/music/albums/:id" element={<AlbumDetail onUnknown={onUnknown} />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { onUnknown };
}

/** Renders the album and opens its second tab. */
async function openManage(user: UserDto = ADMIN) {
  renderDetail(user);
  const name = user.role === 'admin' ? 'Manage' : 'Details';
  await userEvent.click(await screen.findByRole('tab', { name }));
}

/** What the Details list says next to a label. */
function detailOf(label: string): HTMLElement {
  return within(screen.getByText(label, { selector: 'dt' }).parentElement!).getByRole('definition');
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.musicAlbumDetail).mockReset();
  vi.mocked(api.musicReleasesSearch).mockReset();
  vi.mocked(api.musicGrabRelease).mockReset();
  vi.mocked(api.musicGrabs).mockReset();
  vi.mocked(api.setAlbumMonitored).mockReset();
  // Defaults: a loaded detail, empty search results.
  vi.mocked(api.musicAlbumDetail).mockResolvedValue(detailFixture());
  vi.mocked(api.musicReleasesSearch).mockResolvedValue({ results: [], errors: [] });
  vi.mocked(api.musicGrabRelease).mockResolvedValue(grabDto());
  vi.mocked(api.musicGrabs).mockResolvedValue({ grabs: [] });
  vi.mocked(api.setAlbumMonitored).mockResolvedValue({ albumId: 'album-1', monitored: false });
});

describe('album pop-up (issue #591)', () => {
  it('shows the album, a link to its artist, and whether it is in the library', async () => {
    renderDetail();

    expect(await screen.findByRole('dialog', { name: 'Please Please Me' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to The Beatels' })).toHaveAttribute(
      'href',
      '/music/artists/artist-1',
    );
    expect(screen.getByText('1963 album')).toBeVisible();
    expect(screen.getByText('1 track')).toBeVisible();
    expect(screen.getByText('In your library')).toBeVisible();
  });

  it.each([
    [1, 1, true, 'In your library · 1 track without a file'],
    [0, 2, true, 'No tracks in your library yet'],
    [2, 0, false, 'In your library · Not monitored'],
  ])('says so with %i files and %i without, monitored: %s', async (files, without, monitored, text) => {
    const { album } = detailFixture();
    vi.mocked(api.musicAlbumDetail).mockResolvedValue(
      detailFixture({
        album: { ...album, monitored },
        tracks: Array.from({ length: files + without }, (_, index) =>
          trackDto({ id: `track-${index}`, filePath: index < files ? '/music/a.flac' : null }),
        ),
      }),
    );
    renderDetail();
    expect(await screen.findByText(text)).toBeVisible();
  });

  it('lists each track with its number, name, length and quality', async () => {
    vi.mocked(api.musicAlbumDetail).mockResolvedValue(
      detailFixture({
        tracks: [
          trackDto(),
          trackDto({ id: 't2', trackNumber: 2, quality: { format: 'mp3', bitrateKbps: 320, gradedFrom: 'filename' } }),
          trackDto({ id: 't3', trackNumber: 3, title: null, quality: null }),
          trackDto({ id: 't4', trackNumber: null, title: null, durationMs: null, filePath: null, quality: null }),
        ],
      }),
    );
    renderDetail();

    const rows = await screen.findAllByRole('listitem');
    const tracks = rows.filter((row) => screen.getByRole('tabpanel').contains(row));
    expect(tracks.map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([
      ['1', 'Love Me Do', '2:04', 'FLAC'],
      ['2', 'Love Me Do', '2:04', 'MP3 · 320kbps'],
      ['3', 'Track 3', '2:04', 'Ungraded'],
      ['', 'Unknown title', '', 'No file'],
    ]);
    expect(screen.queryByRole('heading', { name: 'Disc 1' })).not.toBeInTheDocument();
  });

  it('names the discs when there are several, or when the only one is not the first', async () => {
    const second = trackDto({ id: 'track-2', discNumber: 2, title: 'Yesterday' });
    vi.mocked(api.musicAlbumDetail).mockResolvedValue(detailFixture({ tracks: [trackDto(), second] }));
    renderDetail();
    const disc = (name: string) => screen.findByRole('list', { name });
    expect(within(await disc('Disc 1')).getByText('Love Me Do')).toBeVisible();
    expect(within(await disc('Disc 2')).getByText('Yesterday')).toBeVisible();

    cleanup();
    vi.mocked(api.musicAlbumDetail).mockResolvedValue(detailFixture({ tracks: [second] }));
    renderDetail();
    expect(within(await disc('Disc 2')).getByText('Yesterday')).toBeVisible();
  });

  it('says so when it has no tracks', async () => {
    vi.mocked(api.musicAlbumDetail).mockResolvedValue(detailFixture({ tracks: [] }));
    renderDetail();
    expect(await screen.findByText(/^No tracks yet\./)).toBeVisible();
  });

  it('keeps file paths to itself, as before', async () => {
    await openManage();
    expect(document.body).not.toHaveTextContent('/data/media');
  });

  it.each([
    ['Lossless', 'Lossless, set on the artist'],
    [null, 'Default profile, set on the artist'],
  ])('says that the quality profile %s is set on the artist', async (qualityProfileName, text) => {
    vi.mocked(api.musicAlbumDetail).mockResolvedValue(detailFixture({ qualityProfileName }));
    await openManage(VIEWER);
    expect(detailOf('Quality profile')).toHaveTextContent(text);
    expect(detailOf('Files')).toHaveTextContent('1 of 1 track');
    expect(detailOf('MusicBrainz ID')).toHaveTextContent('4d5b1d6f-9d3a-4d31-8d5e-31a5b8f0c2b1');
  });

  it('reports an album that does not exist', async () => {
    vi.mocked(api.musicAlbumDetail).mockRejectedValue(new ApiError(404, { error: 'not_found' }));
    const { onUnknown } = renderDetail();
    await waitFor(() => expect(onUnknown).toHaveBeenCalled());
  });
});

describe('album detail admin flows (issue #42)', () => {
  it('toggles album monitoring', async () => {
    const user = userEvent.setup();
    await openManage();

    const toggle = await screen.findByRole('switch', { name: 'Monitored' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    expect(api.setAlbumMonitored).toHaveBeenCalledWith('album-1', false);
  });

  it('shows a management failure as inline text', async () => {
    const user = userEvent.setup();
    vi.mocked(api.setAlbumMonitored).mockRejectedValue(
      new ApiError(404, { error: 'album_not_found' }),
    );
    await openManage();

    await user.click(await screen.findByRole('switch', { name: 'Monitored' }));
    expect(await screen.findByText('This is no longer in your library.')).toBeInTheDocument();
  });

  it('hides the monitored toggle from non-admin users', async () => {
    await openManage(VIEWER);

    expect(screen.queryByRole('switch', { name: 'Monitored' })).not.toBeInTheDocument();
  });
});

describe('album release search (issue #42)', () => {
  it('searches with the artist-and-album prefill', async () => {
    const user = userEvent.setup();
    await openManage();

    const input = screen.getByRole('searchbox', { name: 'Search releases' });
    expect(input).toHaveValue('The Beatels Please Please Me');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.musicReleasesSearch).toHaveBeenCalledWith('The Beatels Please Please Me');
  });
});

describe('album grab capability (#161)', () => {
  /** One search result the panel renders — the grab target. */
  function searchWithOneRelease() {
    vi.mocked(api.musicReleasesSearch).mockResolvedValue({
      results: [
        {
          title: GRAB_RELEASE_TITLE,
          size: 204800,
          seeders: 4,
          leechers: 0,
          downloadUrl: GRAB_MAGNET,
          guid: 'guid-1',
          category: 3010,
        },
      ],
      errors: [],
    });
  }

  it('grabs a searched release with the album scope and refreshes the history', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    await openManage();

    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    await user.click(await screen.findByRole('button', { name: /^Grab / }));

    expect(api.musicGrabRelease).toHaveBeenCalledWith({
      title: GRAB_RELEASE_TITLE,
      downloadUrl: GRAB_MAGNET,
      guid: 'guid-1',
      size: 204800,
      seeders: 4,
      category: 3010,
      albumId: 'album-1',
    });
    // The button confirms the grab, and the history query is scoped to
    // this album (the invalidation refires it).
    expect(await screen.findByRole('button', { name: /^Grabbed / })).toBeInTheDocument();
    expect(api.musicGrabs).toHaveBeenCalledWith('album-1');
  });

  it('renders the album grab history', async () => {
    vi.mocked(api.musicGrabs).mockResolvedValue({ grabs: [grabDto()] });
    await openManage();

    expect(await screen.findByRole('heading', { name: 'Grab history' })).toBeInTheDocument();
    expect(screen.getByText(GRAB_RELEASE_TITLE)).toBeInTheDocument();
    expect(screen.getByText('Sent')).toBeInTheDocument();
  });

  it('shows a failed import reason on the history row', async () => {
    vi.mocked(api.musicGrabs).mockResolvedValue({
      grabs: [grabDto({ status: 'failed', reason: 'no_root_folder' })],
    });
    await openManage();

    expect(await screen.findByText(/^Import failed: there’s no media folder for this download’s category/)).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('shows a grab failure under the release row', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    vi.mocked(api.musicGrabRelease).mockRejectedValue(
      new ApiError(400, { error: 'not_grabbable' }),
    );
    await openManage();

    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    await user.click(screen.getByRole('button', { name: /^Grab / }));

    expect(await screen.findByText(/can’t go to a download client/)).toBeInTheDocument();
  });

  it('hides the grab button and history from non-admin users', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    await openManage(VIEWER);

    // The search itself stays user-scoped; only the acquisition surface
    // is admin-only.
    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    expect(await screen.findByText(GRAB_RELEASE_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Grab / })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Grab history' })).not.toBeInTheDocument();
    expect(api.musicGrabs).not.toHaveBeenCalled();
    expect(api.musicGrabRelease).not.toHaveBeenCalled();
  });
});