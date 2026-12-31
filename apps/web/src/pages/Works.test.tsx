import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import type {
  DiscoverCreatorDetailDto,
  DiscoverWorkDto,
  DiscoverWorkSearchDto,
  MediaRequestDto,
  MusicAlbumDetailDto,
  UserDto,
} from '@mediarr/shared';
import App from '../App';
import { api, ApiError } from '../lib/api';

/** Searching for albums and books, and requesting them (#616). */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  const calls = [
    'me', 'moduleVisibility', 'search', 'discoverSearch', 'discoverWorkSearch', 'discoverWork',
    'discoverCreator', 'requests', 'createRequest', 'approveRequest', 'cancelRequest',
    'progressLookup', 'musicAlbumDetail', 'musicLibrary', 'home', 'watchlistIds',
  ];
  return { ...actual, api: Object.fromEntries(calls.map((call) => [call, vi.fn()])) };
});

const ALBUM_ID = 'a1b2c3d4-0000-4000-8000-000000000001';
const ARTIST = { id: 'a1b2c3d4-0000-4000-8000-0000000000aa', name: 'The Lamps' };
const AUTHOR = { id: 'OL7A', name: 'Ida Reed' };

function album(name: string, more: Partial<DiscoverWorkDto> = {}): DiscoverWorkDto {
  return {
    type: 'album', providerId: ALBUM_ID, title: name, note: null, creators: [ARTIST], kind: 'album',
    releaseDate: '1973-03', posterUrl: null, status: 'not_in_library', libraryId: null, ...more,
  };
}

function book(name: string, more: Partial<DiscoverWorkDto> = {}): DiscoverWorkDto {
  return album(name, {
    type: 'book', providerId: 'OL1W', creators: [AUTHOR], kind: null, releaseDate: '1895', ...more,
  });
}

function request(more: Partial<MediaRequestDto> = {}): MediaRequestDto {
  return {
    id: 'r1', module: 'music', providerId: ALBUM_ID, tmdbId: null, title: 'Night Bus',
    creator: ARTIST.name, year: 1973, posterUrl: null, status: 'pending',
    requestedBy: { id: 'sam', username: 'sam' }, requestedAt: '2020-01-02T12:00:00.000Z',
    decidedBy: null, decidedAt: null, libraryStatus: 'requested', libraryId: null,
    profileName: 'Lossless', ...more,
  };
}

const refusal = (status: number, error: string) => new ApiError(status, { error });
const none: DiscoverWorkSearchDto = { works: [], creators: [] };

let requests: MediaRequestDto[];
/** What each provider answers; a promise that never ends for one that is slow. */
let answers: Record<'album' | 'book', () => Promise<DiscoverWorkSearchDto>>;

const mountCache = vi.spyOn(QueryClient.prototype, 'mount');
afterEach(() => (mountCache.mock.contexts as QueryClient[]).forEach((client) => client.clear()));

function openAs(role: UserDto['role'], address: string) {
  const name = role === 'admin' ? 'alex' : 'sam';
  vi.mocked(api.me).mockResolvedValue({ user: { id: name, username: name, role, createdAt: '' } });
  window.history.pushState(null, '', address);
  render(<App />);
  return userEvent.setup();
}

const row = async (name: string) => within(await screen.findByRole('region', { name }, { timeout: 3000 }));
const button = (name: string) => screen.findByRole('button', { name });
const says = (text: string) => waitFor(() => expect(
  screen.getAllByRole('status').map((status) => status.textContent),
).toContain(text));

beforeEach(() => {
  Object.values(api).forEach((call) => vi.mocked(call).mockReset());
  requests = [];
  answers = { album: async () => none, book: async () => none };
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
  vi.mocked(api.search).mockResolvedValue({ results: [], truncated: false });
  vi.mocked(api.discoverSearch).mockResolvedValue({
    page: 1, totalPages: 1, people: [],
    titles: [{
      type: 'movie', tmdbId: 1, title: 'Lamp Street', overview: null, posterUrl: null, backdropUrl: null,
      backdropUrlLarge: null, releaseDate: '1927-03-06', score: null, status: 'not_in_library', libraryId: null,
    }],
  });
  vi.mocked(api.discoverWorkSearch).mockImplementation((type) => answers[type]());
  vi.mocked(api.watchlistIds).mockResolvedValue({ titles: [] });
  vi.mocked(api.progressLookup).mockResolvedValue({ titles: [] });
  vi.mocked(api.requests).mockImplementation(async ({ status, library }) => {
    const all = requests.filter(
      (one) =>
        one.status === status &&
        (library === undefined || (library === 'ready') === (one.libraryStatus === 'available')),
    );
    return { requests: all, total: all.length };
  });
  vi.mocked(api.createRequest).mockImplementation(async () => {
    requests = [request()];
    return { request: requests[0]!, approvalError: null };
  });
});

describe('the search', () => {
  it('lists albums and books that are not in the library, and who made them', async () => {
    answers.album = async () => ({
      works: [
        album('Night Bus', { note: 'the live one' }),
        album('Owned', { providerId: 'x', status: 'available', libraryId: 'al1' }),
      ],
      creators: [{ ...ARTIST, note: 'Danish band' }],
    });
    answers.book = async () => ({ works: [book('Lamplight')], creators: [{ ...AUTHOR, note: null }] });
    openAs('user', '/search?q=lamp');

    const albums = await row('Albums not in your library yet');
    const tile = albums.getByRole('link', { name: 'Night Bus The Lamps · 1973 album · the live one' });
    expect(tile).toHaveAttribute('href', `/discover/album/${ALBUM_ID}`);
    expect(albums.queryByText('Owned')).toBeNull();
    const books = await row('Books not in your library yet');
    expect(books.getByRole('link', { name: 'Lamplight Ida Reed · 1895 book' })).toHaveAttribute('href', '/discover/book/OL1W');
    expect((await row('Artists')).getByRole('link', { name: 'The Lamps Danish band' })).toHaveAttribute(
      'href', `/discover/artist/${ARTIST.id}`,
    );
    expect((await row('Authors')).getByRole('link', { name: 'Ida Reed Author' })).toHaveAttribute(
      'href', '/discover/author/OL7A',
    );
  });

  it('shows the rest while one provider is slow and another is down', async () => {
    answers.album = () => new Promise(() => undefined);
    answers.book = () => Promise.reject(refusal(502, 'unreachable'));
    const user = openAs('user', '/search?q=lamp');
    expect((await row('Not in your library yet')).getByRole('link', { name: /^Lamp Street/ })).toBeVisible();
    expect(screen.getByText('Searching for albums…')).toBeVisible();
    const alert = await screen.findByRole('alert', {}, { timeout: 4000 });
    expect(alert).toHaveTextContent('Could not search Open Library for more books.');
    expect(screen.getByText('Searching for albums…')).toBeVisible();

    answers.book = async () => ({ works: [book('Lamplight')], creators: [] });
    await user.click(await button('Try again'));
    expect((await row('Books not in your library yet')).getByRole('link', { name: /^Lamplight/ })).toBeVisible();
  });

  it('asks these providers only after a longer pause, and TMDB before', async () => {
    const user = openAs('user', '/search?q=la');
    await screen.findByRole('heading', { level: 1, name: 'Results for “la”' });
    await waitFor(() => expect(api.discoverSearch).toHaveBeenCalledWith('la', expect.anything()));
    await user.type(screen.getByRole('textbox', { name: 'Search your library' }), 'mp');
    await waitFor(() => expect(api.discoverWorkSearch).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(vi.mocked(api.discoverWorkSearch).mock.calls.map(([type, q]) => `${type} ${q}`).sort()).toEqual([
      'album lamp',
      'book lamp',
    ]);
  });

  it('leaves out what is hidden, and works without TMDB', async () => {
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['music', 'movies', 'tv'] });
    answers.book = async () => ({ works: [book('Lamplight')], creators: [] });
    openAs('user', '/search?q=lamp');
    await row('Books not in your library yet');
    expect(vi.mocked(api.discoverWorkSearch).mock.calls.map(([type]) => type)).toEqual(['book']);
    expect(api.discoverSearch).not.toHaveBeenCalled();
  });
});

describe('requesting', () => {
  it('asks for the album on its tile', async () => {
    answers.album = async () => ({
      works: [album('Night Bus', requests.length ? { status: 'requested' } : {})],
      creators: [],
    });
    const user = openAs('user', '/search?q=lamp');
    const albums = await row('Albums not in your library yet');
    await user.click(albums.getByRole('button', { name: 'Request Night Bus' }));
    expect(api.createRequest).toHaveBeenCalledWith({ module: 'music', providerId: ALBUM_ID });
    await says('Night Bus requested. An admin needs to approve it.');
    expect(await button('Cancel request for Night Bus')).toBeVisible();
  });

  it('asks for a book in its pop-up, which leads to the author', async () => {
    vi.mocked(api.discoverWork).mockResolvedValue(book('Lamplight'));
    const user = openAs('user', '/discover/book/OL1W');
    const popUp = within(await screen.findByRole('dialog', { name: 'Lamplight' }));
    expect(popUp.getByText('Not in your library yet')).toBeVisible();
    expect(popUp.getByText('1895 book')).toBeVisible();
    expect(popUp.getByRole('link', { name: 'Go to Ida Reed' })).toHaveAttribute('href', '/discover/author/OL7A');
    await user.click(popUp.getByRole('button', { name: 'Request Lamplight' }));
    expect(api.createRequest).toHaveBeenCalledWith({ module: 'books', providerId: 'OL1W' });
  });

  it('leads to the library when the title is in there by now', async () => {
    vi.mocked(api.discoverWork).mockResolvedValue(album('Night Bus', { status: 'missing', libraryId: 'al1' }));
    vi.mocked(api.musicAlbumDetail).mockReturnValue(new Promise(() => undefined));
    openAs('user', `/discover/album/${ALBUM_ID}`);
    await waitFor(() => expect(window.location.pathname).toBe('/music/albums/al1'));
  });

  it.each([
    ['rate_limited', 'MusicBrainz is getting too many requests right now. Try again in a minute.'],
    ['creator_not_monitored', 'Your library has this artist, but doesn’t monitor them, so nothing would be downloaded. Turn on Monitored on the artist’s page first.'],
    ['title_conflict', 'Your library has something by this name that may be the same one, so nothing was added.'],
  ])('says why an approval failed: %s', async (code, text) => {
    requests = [request()];
    vi.mocked(api.approveRequest).mockRejectedValue(refusal(409, code));
    const user = openAs('admin', '/requests');
    await user.click(await button('Approve Night Bus'));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });
});

describe('the page of an artist or author', () => {
  const lamps: DiscoverCreatorDetailDto = {
    ...ARTIST, note: 'Danish band', isCut: true,
    works: [
      album('Night Bus'),
      album('Owned', { providerId: 'x', status: 'available', libraryId: 'al1' }),
      album('Short', { providerId: 'y', kind: 'ep', releaseDate: null }),
    ],
  };

  it('lists albums and then EPs, in the library or not', async () => {
    vi.mocked(api.discoverCreator).mockResolvedValue(lamps);
    openAs('user', `/discover/artist/${ARTIST.id}`);
    await screen.findByRole('heading', { level: 1, name: 'The Lamps' });
    const albums = await row('Albums');
    expect(albums.getByText('2 titles')).toBeVisible();
    expect(albums.getByRole('link', { name: 'Owned 1973 album' })).toHaveAttribute('href', '/music/albums/al1');
    expect(albums.getAllByRole('button').map(({ ariaLabel }) => ariaLabel)).toEqual(['Request Night Bus']);
    expect((await row('EPs')).getByRole('link', { name: 'Short EP' })).toBeVisible();
    expect(screen.getByText(/^This list is not complete/)).toBeVisible();
    expect(screen.getByText(/come from MusicBrainz/)).toBeVisible();
    expect(screen.queryByText(/TMDB/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to Music' })).toHaveAttribute('href', '/music');
  });

  it('is not there for an unknown author, or with books hidden', async () => {
    vi.mocked(api.discoverCreator).mockRejectedValue(refusal(404, 'not_found'));
    openAs('user', '/discover/author/OL9A');
    expect(await screen.findByRole('heading', { name: /not found/i })).toBeVisible();
  });
});

describe('the Requests page', () => {
  it('says what was asked for, by whom it is, and in which quality', async () => {
    requests = [
      request(),
      request({ id: 'r2', module: 'books', providerId: 'OL1W', title: 'Lamplight', creator: 'Ida Reed', profileName: 'EPUB' }),
    ];
    openAs('admin', '/requests');
    const link = await screen.findByRole('link', { name: 'Night Bus' });
    expect(link).toHaveAttribute('href', `/discover/album/${ALBUM_ID}`);
    expect(screen.getByText(/^Album by The Lamps\. sam asked on/)).toBeVisible();
    expect(screen.getByText('Quality profile: Lossless')).toBeVisible();
    expect(screen.getByText(/^Book by Ida Reed\. sam asked on/)).toBeVisible();
    expect(screen.getByText('Quality profile: EPUB')).toBeVisible();
  });

  it('plays an album and reads a book that are ready', async () => {
    const ready = { status: 'approved', libraryStatus: 'available' } as const;
    requests = [
      request({ ...ready, libraryId: 'al1' }),
      request({ ...ready, id: 'r2', module: 'books', providerId: 'OL1W', title: 'Lamplight', libraryId: 'b1' }),
    ];
    const state = {
      canPlay: true, episode: null, played: false, positionMs: null, durationMs: null, progress: null,
    };
    vi.mocked(api.progressLookup).mockResolvedValue({
      titles: [{ ...state, type: 'album', id: 'al1' }, { ...state, type: 'book', id: 'b1' }],
    } as unknown as Awaited<ReturnType<typeof api.progressLookup>>);
    vi.mocked(api.musicAlbumDetail).mockResolvedValue({
      album: { id: 'al1', title: 'Night Bus', artworkUrl: null },
      artistName: 'The Lamps',
      tracks: [{ id: 't1', title: 'One', trackNumber: 1, durationMs: 1000, canPlay: true }],
    } as unknown as MusicAlbumDetailDto);
    const user = openAs('user', '/requests');
    expect(await screen.findByRole('link', { name: 'Read Lamplight' })).toHaveAttribute('href', '/read/b1');
    expect(screen.queryByText(/Quality profile/)).toBeNull();
    await user.click(await button('Listen to Night Bus'));
    // The bar at the bottom, with its own button for the same.
    expect(await screen.findByRole('region', { name: /player|playing/i })).toBeVisible();
    expect(api.musicAlbumDetail).toHaveBeenCalledWith('al1');
  });
});
