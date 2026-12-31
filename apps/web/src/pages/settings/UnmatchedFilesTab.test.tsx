// Settings > Unmatched files, and the files in a Manage tab (#645). The real
// api client runs over a stubbed fetch, so the requests are what is checked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type {
  MatchFilesResponse,
  TitleChoice,
  TitleFile,
  UnmatchedEntry,
  UnmatchedListDto,
  UserDto,
} from '@mediarr/shared';
import { ToastOutlet, ToastProvider } from '../../components/Toast';
import { TitleFiles } from '../../components/TitleFiles';
import { AuthProvider } from '../../lib/auth';
import UnmatchedFilesTab from './UnmatchedFilesTab';

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-01T12:00:00.000Z',
};
const COUNTS = { tv: 6, movies: 0, music: 0, books: 0, ignored: 0 };

const entry = (over: Partial<UnmatchedEntry>): UnmatchedEntry => ({
  module: 'tv',
  fileIds: ['a1', 'a2', 'a3', 'a4', 'a5'],
  name: 'Invaders',
  path: '/media/tv',
  fileNames: ['e1.mkv', 'e2.mkv', 'e3.mkv'],
  reason: 'no_clear_match',
  ...over,
});
const SINGLE = entry({
  fileIds: ['b1'],
  name: 'pilot.mkv',
  path: '/media/tv/Lucy',
  fileNames: ['pilot.mkv'],
  reason: 'no_episode_number',
});
const title = (over: Partial<TitleChoice>): TitleChoice => ({
  titleId: null,
  providerId: '99',
  title: 'The Invaders',
  year: 1967,
  creator: null,
  posterUrl: null,
  seasons: 2,
  episodesFit: { fit: 5, of: 5 },
  ...over,
});
const file = (over: Partial<TitleFile>): TitleFile => ({
  id: 'f1',
  name: 'Movie 1080p.mkv',
  path: '/media/movies/Movie/Movie 1080p.mkv',
  size: 7_730_941_132,
  quality: null,
  role: null,
  isMissing: false,
  ...over,
});

let requests: { address: string; body: unknown }[];
let answers: Map<string, { status: number; body?: unknown }>;
const ok = (body: unknown) => ({ status: 200, body });
const NOTHING = { status: 204 };

function setList(list: string, entries: UnmatchedEntry[], counts: UnmatchedListDto['counts'] = COUNTS) {
  answers.set(`GET /api/v1/unmatched-files?list=${list}`, ok({ counts, entries }));
}

beforeEach(() => {
  requests = [];
  answers = new Map([
    ['GET /api/v1/auth/me', ok({ user: ADMIN })],
    ['POST /api/v1/unmatched-files/guesses', ok({ titles: [title({})], providerError: null })],
    ['POST /api/v1/unmatched-files/ignore', NOTHING],
    ['POST /api/v1/unmatched-files/stop-ignoring', NOTHING],
    ['POST /api/v1/unmatched-files/undo', NOTHING],
  ]);
  setList('tv', [entry({}), SINGLE]);
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const address = `${init?.method ?? 'GET'} ${path}`;
    if (!address.startsWith('GET')) {
      requests.push({ address, body: JSON.parse((init?.body as string | undefined) ?? 'null') });
    }
    const { status, body } = answers.get(address) ?? { status: 404, body: { error: 'not_found' } };
    return status === 204 ? new Response(null, { status }) : Response.json(body, { status });
  });
});

afterEach(() => vi.unstubAllGlobals());

function renderPage(address = '/', page = <UnmatchedFilesTab />) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AuthProvider>
        <MemoryRouter initialEntries={[address]}>
          <ToastProvider>
            {page}
            <ToastOutlet isPage />
          </ToastProvider>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const message = (text: string | RegExp) => screen.findByText(text, { selector: '[role=status]' });
const sent = (end: string) => requests.filter(({ address }) => address.endsWith(end));

const MATCHED: MatchFilesResponse = {
  titleId: 't1',
  title: 'The Invaders',
  fileIds: ['a1', 'a2', 'a3', 'a4', 'a5'],
  withoutEpisode: 0,
  stoppedMonitoring: [],
};

describe('the page', () => {
  it('opens on the first type that has files', async () => {
    setList('tv', [], { ...COUNTS, tv: 0, books: 1 });
    setList('books', [entry({ module: 'books', fileIds: ['c1'], name: 'dune.epub' })], {
      ...COUNTS,
      tv: 0,
      books: 1,
    });
    renderPage();
    expect(await screen.findByText('dune.epub')).toBeVisible();
    expect(screen.getByText('Books, 1')).toBeVisible();
  });

  it('is for admins only', async () => {
    answers.set('GET /api/v1/auth/me', ok({ user: { ...ADMIN, role: 'member' } }));
    renderPage();
    expect(await screen.findByText(/admin/i)).toBeVisible();
    expect(screen.queryByText('/media/tv')).toBeNull();
  });

  it('matches a series folder to a guess, and takes it back', async () => {
    const user = userEvent.setup();
    answers.set('POST /api/v1/unmatched-files/match', ok({ ...MATCHED, withoutEpisode: 2 }));
    renderPage('/?list=tv');
    await user.click(await screen.findByRole('button', { name: 'Choose title for Invaders' }));
    expect(screen.getByText('and 2 more')).toBeVisible();
    expect(
      await screen.findByText('1967 series, 2 seasons. All 5 episode numbers fit'),
    ).toBeVisible();
    await user.click(button('Use this: The Invaders, 1967'));
    expect(
      await message('5 files matched to The Invaders. 2 stay on the list, because their episodes aren’t known.',
      ),
    ).toBeVisible();
    expect(sent('/match')).toEqual([
      {
        address: 'POST /api/v1/unmatched-files/match',
        body: {
          module: 'tv',
          fileIds: MATCHED.fileIds,
          title: { providerId: '99', year: 1967 },
          episode: null,
        },
      },
    ]);
    await user.click(button(/^Undo/));
    await waitFor(() =>
      expect(sent('/undo').map(({ body }) => body)).toEqual([{ fileIds: MATCHED.fileIds }]),
    );
  });

  it('says which episode a single file is, and not half of it', async () => {
    const user = userEvent.setup();
    answers.set('POST /api/v1/unmatched-files/match', ok({ ...MATCHED, fileIds: ['b1'] }));
    renderPage('/?list=tv');
    await user.click(await screen.findByRole('button', { name: 'Choose title for pilot.mkv' }));
    const use = await screen.findByRole('button', { name: /^Use this/ });
    await user.type(screen.getByLabelText('Season'), '1');
    await user.click(use);
    expect(screen.getByText('Fill in both numbers, or neither.')).toBeVisible();
    expect(sent('/match')).toEqual([]);
    await user.type(screen.getByLabelText('Episode'), '3');
    await user.click(use);
    await waitFor(() =>
      expect(sent('/match')[0]?.body).toMatchObject({ episode: { season: 1, episode: 3 } }),
    );
  });

  it('searches, and still shows the library without a TMDB key', async () => {
    const user = userEvent.setup();
    answers.set(
      'POST /api/v1/unmatched-files/titles',
      ok({
        titles: [title({ titleId: 't1', title: 'Invaders of Mars', episodesFit: null })],
        providerError: 'provider_not_configured',
      }),
    );
    renderPage('/?list=tv');
    await user.click(await screen.findByRole('button', { name: 'Choose title for Invaders' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Type a title, or paste a TMDB or IMDb ID' }),
      'mars{Enter}',
    );
    expect(await screen.findByText('Invaders of Mars')).toBeVisible();
    expect(screen.getByText('1967 series, 2 seasons. In your library')).toBeVisible();
    expect(
      screen.getByText('Without a TMDB key, Mediarr can only search your own library.'),
    ).toBeVisible();
    expect(sent('/titles')[0]?.body).toMatchObject({ query: 'mars' });
  });

  it('says why a match failed, and keeps the list', async () => {
    const user = userEvent.setup();
    answers.set('POST /api/v1/unmatched-files/match', {
      status: 409,
      body: { error: 'nothing_to_match' },
    });
    renderPage('/?list=tv');
    await user.click(await screen.findByRole('button', { name: 'Choose title for Invaders' }));
    await user.click(await screen.findByRole('button', { name: /^Use this/ }));
    expect(
      await screen.findByText('These files have changed in the meantime. Reload the page.'),
    ).toBeVisible();
  });

  it('ignores several at once, and takes it back', async () => {
    const user = userEvent.setup();
    renderPage('/?list=tv');
    await user.click(await screen.findByRole('checkbox', { name: 'Select all 6 files' }));
    expect(screen.getByRole('checkbox', { name: '6 files selected' })).toBeChecked();
    await user.click(button('Ignore'));
    expect(await message('6 files ignored.')).toBeVisible();
    const body = { fileIds: ['a1', 'a2', 'a3', 'a4', 'a5', 'b1'] };
    expect(sent('/ignore')[0]?.body).toEqual(body);
    await user.click(button(/^Undo/));
    await waitFor(() => expect(sent('/stop-ignoring')[0]?.body).toEqual(body));
  });

  it('matches several to one title, but none whose name cannot be read', async () => {
    const user = userEvent.setup();
    setList('tv', [
      entry({}),
      SINGLE,
      entry({ fileIds: ['d1'], name: 'bad', reason: 'name_not_utf8' }),
    ]);
    answers.set('POST /api/v1/unmatched-files/match', ok(MATCHED));
    renderPage('/?list=tv');
    await user.click(await screen.findByRole('checkbox', { name: /^Select all/ }));
    expect(screen.queryByRole('button', { name: 'Choose title for bad' })).toBeNull();
    await user.click(button('Match to one title'));
    expect(await screen.findByText('Which series are these 6 files?')).toBeVisible();
    await user.click(await screen.findByRole('button', { name: /^Use this/ }));
    await waitFor(() =>
      expect(sent('/match')[0]?.body).toMatchObject({
        fileIds: ['a1', 'a2', 'a3', 'a4', 'a5', 'b1'],
      }),
    );
  });

  it('puts an ignored file back', async () => {
    const user = userEvent.setup();
    setList('ignored', [SINGLE]);
    renderPage('/?list=ignored');
    await user.click(await screen.findByRole('button', { name: 'Stop ignoring pilot.mkv' }));
    expect(await message('pilot.mkv is back on its list.')).toBeVisible();
    expect(sent('/stop-ignoring')[0]?.body).toEqual({ fileIds: ['b1'] });
  });

  it('keeps the filter within reach when few files are left', async () => {
    const user = userEvent.setup();
    const names = Array.from({ length: 40 }, (_, index) => `file ${index}.mkv`);
    const entries = names.map((name, index) => entry({ fileIds: [`x${index}`], name }));
    setList('tv', entries);
    renderPage('/?list=tv');
    const filter = await screen.findByRole('searchbox', { name: 'Filter by name or folder' });
    await user.type(filter, 'file 39');
    setList('tv', entries.slice(0, 2));
    await user.click(await screen.findByRole('button', { name: 'Ignore file 39.mkv' }));
    expect(await screen.findByText(/Nothing matches/)).toBeVisible();
    await user.clear(screen.getByRole('searchbox', { name: 'Filter by name or folder' }));
    expect(await screen.findByText('file 1.mkv')).toBeVisible();
  });

  it('draws a long list bit by bit, and acts only on what the filter leaves', async () => {
    const user = userEvent.setup();
    setList(
      'tv',
      Array.from({ length: 5000 }, (_, index) =>
        entry({ fileIds: [`x${index}`], name: `file ${index}.mkv` }),
      ),
    );
    renderPage('/?list=tv');
    await screen.findByText('file 0.mkv');
    expect(screen.getAllByRole('listitem').length).toBeLessThan(60);
    await user.click(button('Show more'));
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Select file 50.mkv' })).toHaveFocus(),
    );
    await user.click(screen.getByRole('checkbox', { name: 'Select file 1.mkv' }));
    await user.type(screen.getByRole('searchbox', { name: 'Filter by name or folder' }), 'file 499');
    await user.click(await screen.findByRole('checkbox', { name: 'Select all 11 files' }));
    await user.click(button('Ignore'));
    await waitFor(() => expect(sent('/ignore')).toHaveLength(1));
    expect((sent('/ignore')[0]!.body as { fileIds: string[] }).fileIds).toHaveLength(11);
  });
});

describe('the files of a title', () => {
  const show = () => renderPage('/', <TitleFiles module="movies" titleId="m1" />);
  const setFiles = (...files: TitleFile[]) =>
    answers.set('GET /api/v1/title-files?module=movies&titleId=m1', ok({ files }));

  it('shows four files first, and the version that plays', async () => {
    const user = userEvent.setup();
    setFiles(
      file({ role: 'default' }),
      ...[2, 3, 4, 5, 6].map((n) => file({ id: `f${n}`, name: `Movie ${n}.mkv`, role: 'other' })),
    );
    show();
    expect(await screen.findByText('7.2 GB. Plays by default')).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    await user.click(button('Show all 6 files'));
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    await waitFor(() => expect(button('Wrong title: Movie 5.mkv')).toHaveFocus());
  });

  it('moves a file to another title', async () => {
    const user = userEvent.setup();
    setFiles(file({}));
    answers.set(
      'POST /api/v1/unmatched-files/guesses',
      ok({
        titles: [
          title({ titleId: 'm1', title: 'This One', seasons: null, episodesFit: null }),
          title({ titleId: 'm2', title: 'Other', seasons: null, episodesFit: null }),
        ],
        providerError: null,
      }),
    );
    answers.set(
      'POST /api/v1/unmatched-files/match',
      ok({ ...MATCHED, title: 'Other', fileIds: ['f1'], stoppedMonitoring: ['This One'] }),
    );
    show();
    await user.click(await screen.findByRole('button', { name: 'Wrong title: Movie 1080p.mkv' }));
    expect(await screen.findByText('Current title')).toBeVisible();
    expect(screen.queryByRole('button', { name: /This One/ })).toBeNull();
    await user.click(button('Use this: Other, 1967'));
    expect(
      await message('1 file matched to Other. Mediarr no longer looks for This One, which has no files left.',
      ),
    ).toBeVisible();
    expect(sent('/match')[0]?.body).toMatchObject({ title: { titleId: 'm2' }, fileIds: ['f1'] });
  });

  it('scans the folder of this title only', async () => {
    const user = userEvent.setup();
    setFiles(file({}));
    answers.set('POST /api/v1/title-files/scan', NOTHING);
    show();
    const scan = await screen.findByRole('button', { name: 'Scan this folder' });
    await user.click(scan);
    expect(await message(/^Scanning the folder/)).toBeVisible();
    expect(sent('/scan')).toEqual([
      { address: 'POST /api/v1/title-files/scan', body: { module: 'movies', titleId: 'm1' } },
    ]);
    expect(scan).toHaveAttribute('aria-disabled', 'true');
  });
});
