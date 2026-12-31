import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MusicAlbumDetailDto } from '@mediarr/shared';
import App from '../App';
import { api, ApiError } from '../lib/api';
import { fakePlayback, loaded, NO_PROGRESS, playTo, sessionFixture } from '../test/video';

/** The music bar on every page, and the large player (#613). */

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  api: {
    me: vi.fn(),
    logout: vi.fn(),
    moduleVisibility: vi.fn(),
    musicLibrary: vi.fn(),
    musicAlbumDetail: vi.fn(),
    movieLibrary: vi.fn(),
    movieLibraryDetail: vi.fn(),
    wantedGets: vi.fn(),
    startPlayback: vi.fn(),
    keepPlaybackAlive: vi.fn(),
    endPlayback: vi.fn(),
    titleProgress: vi.fn(),
    readingBook: vi.fn(),
    bookDetail: vi.fn(),
  },
}));

const track = (number: number, canPlay = true) => ({
  ...{ id: `t${number}`, albumId: 'planets', discNumber: 1, trackNumber: number },
  ...{ title: `Planet ${number}`, durationMs: 200_000, isrc: null, mediaItemId: null },
  ...{ filePath: canPlay ? 'a.flac' : null, quality: null, canPlay },
});
const ALBUM: MusicAlbumDetailDto = {
  album: {
    ...{ id: 'planets', artistId: 'holst', title: 'The Planets', releaseMbid: null },
    ...{ releaseGroupId: null, year: 1918, monitored: true, mediaItemId: null, artworkUrl: null },
    ...{ quality: null, createdAt: '2026-01-01T00:00:00.000Z' },
  },
  artistName: 'Gustav Holst',
  qualityProfileName: null,
  tracks: [track(1), track(2, false), track(3)],
};

let elements: HTMLAudioElement[];
const playing = () => elements.find((audio) => audio.getAttribute('src'));
const bar = () => screen.getAllByRole('region', { name: 'Now playing', hidden: true }).at(-1)!;
const inBar = (name: string | RegExp) => within(bar()).getByRole('button', { name, hidden: true });
const hasBar = () => screen.queryAllByRole('region', { name: 'Now playing', hidden: true }).length > 0;

function openAt(address: string) {
  window.history.pushState(null, '', address);
  render(<App />);
  return userEvent.setup();
}

async function load() {
  await waitFor(() => expect(playing()).toBeDefined());
  act(() => loaded(playing()!, 200));
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  fakePlayback();
  elements = [];
  const RealAudio = window.Audio;
  vi.stubGlobal('Audio', function FakeAudio() {
    const audio = new RealAudio();
    elements.push(audio);
    return audio;
  });
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
  });
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
  vi.mocked(api.musicLibrary).mockResolvedValue({ artists: [], total: 0 });
  vi.mocked(api.movieLibrary).mockResolvedValue({ movies: [], total: 0 });
  vi.mocked(api.musicAlbumDetail).mockResolvedValue(ALBUM);
  vi.mocked(api.titleProgress).mockResolvedValue(NO_PROGRESS);
  vi.mocked(api.startPlayback).mockImplementation(async ({ title }) => sessionFixture(title.id));
  vi.mocked(api.endPlayback).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the music player', () => {
  it('plays on while the pages change, and stops when the user signs out', async () => {
    const user = openAt('/music/albums/planets');
    await user.click(await screen.findByRole('button', { name: 'Listen to The Planets' }));
    await load();
    const audio = playing()!;
    expect(inBar(/^Open the player:\s*Planet 1/)).toBeTruthy();
    expect(document.documentElement.dataset.audioBar).toBe('');

    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('link', { name: 'Movies' }));
    await screen.findByRole('heading', { name: 'Movies' });
    expect(audio.paused).toBe(false);
    expect(inBar('Pause')).toBeTruthy();

    vi.mocked(api.logout).mockResolvedValue(undefined);
    await user.click(screen.getByRole('button', { name: /account/i }));
    await user.click(screen.getByText('Sign out'));
    await waitFor(() => expect(hasBar()).toBe(false));
    expect(audio.paused).toBe(true);
    expect(audio.getAttribute('src')).toBeNull();
    expect(document.documentElement.dataset.audioBar).toBeUndefined();
  });

  it('can be used while a pop-up is open', async () => {
    const user = openAt('/music/albums/planets');
    await user.click(await screen.findByRole('button', { name: 'Play Planet 3' }));
    await load();
    const dialog = screen.getByRole('dialog');
    expect(dialog.contains(bar())).toBe(true);
    await user.click(inBar('Pause'));
    expect(playing()!.paused).toBe(true);
    // In the list, the current track goes on where it was.
    await user.click(within(dialog).getByRole('button', { name: 'Play Planet 3' }));
    expect(playing()!.paused).toBe(false);
    expect(api.startPlayback).toHaveBeenCalledTimes(1);
  });

  it('leaves the focus in a pop-up that is still loading', async () => {
    localStorage.setItem(
      'mediarr.audio',
      JSON.stringify({ userId: 'u1', list: { type: 'album', id: 'planets' }, itemId: 't1', positionMs: 0 }),
    );
    openAt('/movies');
    await waitFor(() => expect(hasBar()).toBe(true));
    vi.mocked(api.movieLibraryDetail).mockReturnValue(new Promise(() => {}));
    act(() => {
      window.history.pushState(null, '', '/movies/m1');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    const dialog = await screen.findByRole('dialog');
    expect(dialog.contains(bar())).toBe(true);
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Close' }));
  });

  it('offers no Play for a track without a file', async () => {
    openAt('/music/albums/planets');
    await screen.findByRole('button', { name: 'Play Planet 1' });
    expect(screen.queryByRole('button', { name: 'Play Planet 2' })).toBeNull();
    expect(screen.getByText('Planet 2')).toBeTruthy();
  });

  it('offers nothing to play when Mediarr has not found the files yet', async () => {
    const tracks = ALBUM.tracks.map((one) => ({ ...one, canPlay: false }));
    vi.mocked(api.musicAlbumDetail).mockResolvedValue({ ...ALBUM, tracks });
    openAt('/music/albums/unknown-files');
    await screen.findByText('Planet 1');
    expect(screen.queryByRole('button', { name: /^(Listen|Play)/ })).toBeNull();
  });

  it('has a large player with the list, and tells the position as a time', async () => {
    const user = openAt('/music/albums/planets');
    await user.click(await screen.findByRole('button', { name: 'Listen to The Planets' }));
    await load();
    act(() => playTo(playing()!, 65));
    await user.click(inBar(/^Open the player:\s*Planet 1/));
    const large = screen.getByRole('dialog', { name: 'Music player' });
    const position = within(large).getByRole('slider', { name: 'Position' });
    expect(position.getAttribute('aria-valuetext')).toBe('1:05 of 3:20');
    expect(within(large).getByText('No file')).toBeTruthy();

    const shuffle = within(large).getByRole('button', { name: 'Shuffle' });
    await user.click(shuffle);
    expect(shuffle.getAttribute('aria-pressed')).toBe('true');
    await user.click(within(large).getByRole('button', { name: 'Next track' }));
    await within(large).findByRole('heading', { name: 'Planet 3' });

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Music player' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'The Planets' })).toBeTruthy();
  });

  it('does not seek in the next track when the one before was dragged', async () => {
    const user = openAt('/music/albums/planets');
    await user.click(await screen.findByRole('button', { name: 'Listen to The Planets' }));
    await load();
    const slider = () => within(bar()).getByRole('slider', { name: 'Position', hidden: true });
    fireEvent.change(slider(), { target: { value: '150' } });
    expect(slider().getAttribute('aria-valuetext')).toBe('2:30 of 3:20');
    await user.click(inBar('Next track'));
    await load();
    expect(inBar(/^Open the player:\s*Planet 3/)).toBeTruthy();
    // Longer than the slider waits.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(playing()!.currentTime).toBe(0);
    expect(slider().getAttribute('aria-valuetext')).toBe('0:00 of 3:20');
  });

  it('scrolls the list to the current track, and not the player around it', async () => {
    // The list shows 0 to 100, and the third row is below that.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = this.matches('dialog li:last-child') ? 260 : 0;
      return new DOMRect(0, top, 100, this.matches('li') ? 40 : 100);
    });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const user = openAt('/music/albums/planets');
      await user.click(await screen.findByRole('button', { name: 'Play Planet 3' }));
      await load();
      await user.click(inBar(/^Open the player:\s*Planet 3/));
      const large = screen.getByRole('dialog', { name: 'Music player' });
      expect(within(large).getByRole('list').scrollTop).toBe(200);
      expect(large.scrollTop).toBe(0);
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });

  it('comes back after a reload, paused at the same place', async () => {
    const user = openAt('/music/albums/planets');
    await user.click(await screen.findByRole('button', { name: 'Play Planet 3' }));
    await load();
    act(() => playTo(playing()!, 42));
    act(() => void window.dispatchEvent(new Event('pagehide')));
    const stored = localStorage.getItem('mediarr.audio')!;
    cleanup();
    localStorage.setItem('mediarr.audio', stored);
    vi.mocked(api.startPlayback).mockClear();

    openAt('/movies');
    await waitFor(() => expect(hasBar()).toBe(true));
    expect(inBar(/^Open the player:\s*Planet 3/)).toBeTruthy();
    expect(within(bar()).getByRole('slider', { hidden: true }).getAttribute('aria-valuetext')).toBe('0:42 of 3:20');
    expect(inBar('Play')).toBeTruthy();
    expect(api.startPlayback).not.toHaveBeenCalled();
  });

  it('does not show one user what another one played', async () => {
    localStorage.setItem(
      'mediarr.audio',
      JSON.stringify({ userId: 'u2', list: { type: 'album', id: 'planets' }, itemId: 't1', positionMs: 0 }),
    );
    openAt('/movies');
    await screen.findByRole('heading', { name: 'Movies' });
    expect(api.musicAlbumDetail).not.toHaveBeenCalled();
    expect(hasBar()).toBe(false);
  });

  it('forgets an album that is gone', async () => {
    vi.mocked(api.musicAlbumDetail).mockRejectedValue(new ApiError(404, { error: 'not_found' }));
    localStorage.setItem(
      'mediarr.audio',
      JSON.stringify({ userId: 'u1', list: { type: 'album', id: 'gone' }, itemId: 't1', positionMs: 0 }),
    );
    openAt('/movies');
    await waitFor(() => expect(localStorage.getItem('mediarr.audio')).toBeNull());
    expect(hasBar()).toBe(false);
  });

  it('keeps the media keys while a book is open, but not while a video is', async () => {
    const handlers = new Map<string, unknown>();
    vi.stubGlobal('MediaMetadata', class {});
    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: { setActionHandler: (action: string, handler: unknown) => handlers.set(action, handler) },
    });
    localStorage.setItem(
      'mediarr.audio',
      JSON.stringify({ userId: 'u1', list: { type: 'album', id: 'planets' }, itemId: 't1', positionMs: 0 }),
    );
    vi.mocked(api.readingBook).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.bookDetail).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.movieLibraryDetail).mockReturnValue(new Promise(() => {}));
    const goTo = (address: string) =>
      act(() => {
        window.history.pushState(null, '', address);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
    try {
      openAt('/movies');
      await waitFor(() => expect(handlers.get('pause')).toBeTypeOf('function'));
      goTo('/read/b1');
      expect(handlers.get('pause')).toBeTypeOf('function');
      goTo('/watch/movie/m1');
      // The video player sets its own only once it has a video.
      expect(handlers.get('nexttrack') ?? null).toBeNull();
    } finally {
      cleanup();
      Reflect.deleteProperty(navigator, 'mediaSession');
    }
  });

  it('is gone for good after Stop', async () => {
    const user = openAt('/music/albums/planets');
    await user.click(await screen.findByRole('button', { name: 'Listen to The Planets' }));
    await load();
    await user.click(inBar('Stop and close the player'));
    expect(hasBar()).toBe(false);
    expect(localStorage.getItem('mediarr.audio')).toBeNull();
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  });
});
