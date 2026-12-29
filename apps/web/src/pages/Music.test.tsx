import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { MusicAlbumListItemDto, MusicLibraryArtistDto, MusicWantedTrackDto, UserDto } from '@mediarr/shared';
import Music from './Music';
import { api } from '../lib/api';
import { AuthProvider } from '../lib/auth';

/** The music library and its Wanted view (issue #594); list-paging.test.tsx has search and paging. */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { me: vi.fn(), wantedGets: vi.fn(), getWanted: vi.fn(), musicLibrary: vi.fn(), musicAlbums: vi.fn(), musicMissing: vi.fn(), musicWanted: vi.fn() },
  };
});

const createdAt = '2026-12-15T00:00:00.000Z';

function artist(overrides: Partial<MusicLibraryArtistDto> = {}): MusicLibraryArtistDto {
  return {
    id: 'artist-1',
    artistMbid: null,
    name: 'Gustav Holst',
    sortName: null,
    monitored: true,
    path: null,
    qualityProfileId: null,
    artworkUrl: null,
    albumCount: 3,
    missingCount: 0,
    createdAt,
    ...overrides,
  };
}

function album(overrides: Partial<MusicAlbumListItemDto> = {}): MusicAlbumListItemDto {
  return {
    id: 'album-1',
    artistId: 'artist-1',
    artistName: 'Gustav Holst',
    title: 'The Planets',
    releaseMbid: null,
    releaseGroupId: null,
    year: 1918,
    monitored: true,
    mediaItemId: null,
    artworkUrl: null,
    quality: null,
    trackCount: 7,
    tracksWithFile: 7,
    missing: false,
    createdAt,
    ...overrides,
  };
}

function track(overrides: Partial<MusicWantedTrackDto> = {}): MusicWantedTrackDto {
  return {
    id: 'track-1',
    albumId: 'album-1',
    discNumber: 1,
    trackNumber: 4,
    title: 'Jupiter',
    durationMs: null,
    isrc: null,
    mediaItemId: null,
    filePath: '/music/jupiter.mp3',
    quality: { format: 'mp3', bitrateKbps: 320, gradedFrom: 'filename' },
    preferredQuality: { format: 'flac' },
    artistName: 'Gustav Holst',
    albumTitle: 'The Planets',
    albumArtworkUrl: null,
    ...overrides,
  };
}

function renderMusic(url = '/', role: UserDto['role'] = 'user') {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role, createdAt: '2026-01-01T00:00:00.000Z' },
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter initialEntries={[url]}>
          <Music />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const tile = (name: RegExp) => screen.findByRole('link', { name });
const section = async (name: string) =>
  within((await screen.findByRole('heading', { name })).closest('section')!);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.musicLibrary).mockResolvedValue({ artists: [], total: 0 });
  vi.mocked(api.musicAlbums).mockResolvedValue({ albums: [], total: 0 });
  vi.mocked(api.musicMissing).mockResolvedValue({ albums: [], total: 0 });
  vi.mocked(api.musicWanted).mockResolvedValue({ upgradeCandidates: [], upgradeCandidatesTotal: 0 });
});

describe('artists', () => {
  it.each([
    ['how many albums there are', {}, '3 albums'],
    ['how many are missing', { albumCount: 1, missingCount: 1 }, '1 album · 1 missing'],
    ['that it is not monitored', { monitored: false }, '3 albums · Not monitored'],
  ])('say %s', async (_name, overrides, caption) => {
    vi.mocked(api.musicLibrary).mockResolvedValue({ artists: [artist(overrides)], total: 1 });
    renderMusic();
    expect(await screen.findByText(caption)).toBeInTheDocument();
  });

  it('show their picture, or their initial without one, and open their page', async () => {
    vi.mocked(api.musicLibrary).mockResolvedValue({
      artists: [artist({ artworkUrl: '/holst.jpg' }), artist({ id: 'artist-2', name: 'Erik Satie' })],
      total: 2,
    });
    renderMusic();
    const holst = await tile(/Gustav Holst/);
    expect(holst).toHaveAttribute('href', '/music/artists/artist-1');
    expect(holst.querySelector('img')).toHaveAttribute('src', '/holst.jpg');
    const satie = await tile(/Erik Satie/);
    expect(satie.querySelector('img')).toBeNull();
    expect(within(satie).getByText('E')).toBeInTheDocument();
  });

  it('are none in an empty library', async () => {
    renderMusic();
    expect(await screen.findByText('No artists tracked yet.')).toBeInTheDocument();
  });

  it('announce a load failure', async () => {
    vi.mocked(api.musicLibrary).mockRejectedValue(new Error('offline'));
    renderMusic();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your artists.');
  });
});

describe('albums', () => {
  it.each([
    ['how many tracks there are', {}, 'Gustav Holst · 7 tracks'],
    ['how many have a file', { tracksWithFile: 5, missing: true }, 'Gustav Holst · 5 of 7 tracks'],
    ['that they are missing', { tracksWithFile: 0, missing: true }, 'Gustav Holst · Missing'],
    [
      'that nobody looks for the files',
      { tracksWithFile: 0, monitored: false },
      'Gustav Holst · No files yet · Not monitored',
    ],
  ])('say %s', async (_name, overrides, caption) => {
    vi.mocked(api.musicAlbums).mockResolvedValue({ albums: [album(overrides)], total: 1 });
    renderMusic('/?view=albums');
    expect(await screen.findByText(caption)).toBeInTheDocument();
  });

  it('open behind their own button', async () => {
    vi.mocked(api.musicAlbums).mockResolvedValue({ albums: [album()], total: 1 });
    const user = renderMusic();
    await user.click(screen.getByRole('button', { name: 'Albums' }));
    expect(await tile(/The Planets/)).toHaveAttribute('href', '/music/albums/album-1');
  });
});

describe('wanted music', () => {
  it('lists the missing albums and the better versions, each with its count', async () => {
    vi.mocked(api.musicMissing).mockResolvedValue({
      albums: [
        album({ tracksWithFile: 0, missing: true }),
        album({ id: 'album-2', title: 'The Mystic Trumpeter', tracksWithFile: 5, missing: true }),
        album({ id: 'album-3', title: 'Unknown', trackCount: 0, tracksWithFile: 0, missing: true }),
      ],
      total: 3,
    });
    vi.mocked(api.musicWanted).mockResolvedValue({
      upgradeCandidates: [
        track(),
        track({ id: 'track-2', title: 'Saturn', discNumber: 2 }),
        track({ id: 'track-3', title: null, trackNumber: null }),
      ],
      upgradeCandidatesTotal: 3,
    });
    const user = renderMusic();
    await user.click(screen.getByRole('button', { name: 'Wanted' }));

    const missing = await section('Missing, 3');
    expect(missing.getByRole('link', { name: 'The Planets' })).toHaveAttribute('href', '/music/albums/album-1');
    expect(missing.getByText('Gustav Holst, 7 tracks')).toBeInTheDocument();
    expect(missing.getByText('Gustav Holst. 2 of 7 tracks without a file.')).toBeInTheDocument();
    expect(missing.getByText('Gustav Holst')).toBeInTheDocument();

    const upgrades = await section('Better version available, 3');
    const have = 'You have MP3 · 320kbps, your profile prefers FLAC.';
    expect(upgrades.getByRole('link', { name: 'Jupiter' })).toHaveAttribute('href', '/music/albums/album-1');
    expect(upgrades.getByText(`Gustav Holst, The Planets, track 4. ${have}`)).toBeInTheDocument();
    expect(upgrades.getByText(`Gustav Holst, The Planets, disc 2, track 4. ${have}`)).toBeInTheDocument();
    expect(upgrades.getByRole('link', { name: 'Unknown title' })).toBeInTheDocument();
    expect(upgrades.getByText(`Gustav Holst, The Planets. ${have}`)).toBeInTheDocument();
  });

  it('says when nothing is wanted', async () => {
    renderMusic('/?view=wanted');
    expect(
      await screen.findByText(
        'No missing albums. Albums matched to your media server aren’t checked for missing tracks.',
      ),
    ).toBeInTheDocument();
    expect(await screen.findByText(/^Nothing to upgrade/)).toBeInTheDocument();
  });

  it('keeps one list when the other fails', async () => {
    vi.mocked(api.musicWanted).mockRejectedValue(new Error('offline'));
    renderMusic('/?view=wanted');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the tracks with a better version.');
    expect(await screen.findByText(/^No missing albums/)).toBeInTheDocument();
  });
});
