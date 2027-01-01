// The switch from Plex or Jellyfin to the media folders (#646). The real api
// client runs over a stubbed fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { LibrarySourceDto, LibrarySwitchCheck, LibrarySwitchModule } from '@mediarr/shared';
import { LibrarySourceNotice } from './LibrarySourceNotice';
import { LibrarySwitch, LibrarySwitchedNote } from './LibrarySwitch';

const OLD: LibrarySourceDto = {
  source: 'media_server',
  switchedAt: null,
  searchesPaused: false,
  result: null,
};
const NEW_INSTALL: LibrarySourceDto = { ...OLD, source: 'folders' };
const GONE = { id: 'gone', title: 'Gone', year: 2001, files: 1, isMonitored: true };
const MOVIES: LibrarySwitchModule = {
  moduleId: 'movies',
  files: 3,
  matched: 2,
  missing: { titles: 1, monitored: 1, items: [GONE] },
  newFiles: 4,
  unidentified: 1,
  waiting: 0,
};
const CHECK: LibrarySwitchCheck = {
  modules: [MOVIES],
  folders: [
    { moduleId: 'movies', path: '/data/movies', files: 3, found: 2, mediaFolder: '/media/movies' },
  ],
  problems: [],
};
const SWITCHED: LibrarySourceDto = {
  source: 'folders',
  switchedAt: '2026-12-31T12:00:00.000Z',
  searchesPaused: true,
  result: { modules: [MOVIES] },
};
const NOT_FOUND = {
  code: 'folder_not_found',
  moduleId: 'movies',
  path: '/data/kids',
  isBlocking: false,
} as const;

let requests: { address: string; body: unknown }[];
let answers: Map<string, { status: number; body: unknown }>;
const API = '/api/v1/library-source';
const answer = (address: string, body: unknown, status = 200) =>
  answers.set(address, { status, body });

beforeEach(() => {
  requests = [];
  answers = new Map();
  answer(`GET ${API}`, OLD);
  answer(`GET ${API}/check`, CHECK);
  answer('GET /api/v1/root-folders', [
    {
      id: 'movies',
      moduleId: 'movies',
      path: '/media/movies',
      createdAt: '2026-12-01T12:00:00.000Z',
      state: 'writable',
      checkedAt: null,
    },
  ]);
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const address = `${init?.method ?? 'GET'} ${path}`;
    if (!address.startsWith('GET')) {
      requests.push({ address, body: JSON.parse((init?.body as string | undefined) ?? 'null') });
    }
    const { status, body } = answers.get(address) ?? { status: 404, body: { error: 'not_found' } };
    return Response.json(body, { status });
  });
});

afterEach(() => vi.unstubAllGlobals());

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderPage(address = '/settings/infrastructure', client = newClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[address]}>
        <LibrarySourceNotice />
        <LibrarySwitch />
        <LibrarySwitchedNote />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function check(user = userEvent.setup()) {
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Check my library' }));
  await screen.findByRole('button', { name: 'Check again' });
  return user;
}

describe('before the switch', () => {
  it('compares only when asked, and says what it found', async () => {
    await check();
    expect(screen.getByText('2 of 3 movies found')).toBeVisible();
    expect(screen.getByText('1 title without a file')).toBeVisible();
    expect(screen.getByText('4 files that the media server doesn’t have')).toBeVisible();
    expect(screen.getByText('1 unmatched file')).toBeVisible();
    expect(screen.getByText('2 of 3 files found in /media/movies')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Gone' })).toHaveAttribute('href', '/movies/gone');
    expect(requests).toEqual([]);
  });

  it('checks again at the first press after coming back to the page', async () => {
    const user = userEvent.setup();
    const client = newClient();
    const { unmount } = renderPage(undefined, client);
    await user.click(await screen.findByRole('button', { name: 'Check my library' }));
    await screen.findByText('2 of 3 movies found');
    unmount();
    renderPage(undefined, client);
    expect(await screen.findByText('2 of 3 movies found')).toBeVisible();
    answer(`GET ${API}/check`, { ...CHECK, modules: [{ ...MOVIES, matched: 3 }] });
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('3 of 3 movies found')).toBeVisible();
  });

  it('switches after a question, and shows the result with the focus on it', async () => {
    const user = await check();
    answer(`POST ${API}/switch`, SWITCHED);
    await user.click(screen.getByRole('button', { name: 'Switch to media folders' }));
    const question = within(screen.getByRole('alertdialog'));
    expect(question.getByText(/1 title has no file/)).toBeVisible();
    await user.click(question.getByRole('button', { name: 'Switch to media folders' }));
    expect(await screen.findByText(/looks for 1 monitored title/)).toBeVisible();
    expect(requests).toEqual([{ address: `POST ${API}/switch`, body: { acceptMissing: false } }]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toContainElement(screen.getByText(/looks for 1 monitored/));
  });

  it('says that a scan could not open some folders', async () => {
    answer(`GET ${API}/check`, {
      ...CHECK,
      problems: [
        { code: 'partly_unreadable', moduleId: 'movies', path: '/media/movies', isBlocking: false },
      ],
    });
    await check();
    expect(screen.getByText(/couldn’t open some folders in \/media\/movies/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Switch to media folders' })).toBeVisible();
  });

  it('asks to accept a folder that was not found', async () => {
    answer(`GET ${API}/check`, { ...CHECK, problems: [NOT_FOUND] });
    const user = await check();
    expect(screen.getByText(/nothing from \/data\/kids was found/)).toBeVisible();
    answer(`POST ${API}/switch`, SWITCHED);
    await user.click(screen.getByRole('button', { name: 'Switch to media folders' }));
    await user.click(screen.getByRole('button', { name: 'Switch all the same' }));
    await waitFor(() => expect(requests[0]?.body).toEqual({ acceptMissing: true }));
  });

  it.each([
    ['folder_unreachable', '/media/movies', /can’t reach \/media\/movies/],
    ['not_scanned', '/media/movies', /hasn’t been scanned completely/],
    ['scanning', '/media/movies', /still being scanned/],
    ['nothing_found', null, /Your media server has them in \/data\/movies/],
  ])('does not offer the switch when: %s', async (code, path, text) => {
    answer(`GET ${API}/check`, {
      ...CHECK,
      problems: [{ code, moduleId: 'movies', path, isBlocking: true }],
    });
    await check();
    expect(screen.getByText('You can’t switch yet')).toBeVisible();
    expect(screen.getByText(text)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Switch to media folders' })).toBeNull();
  });

  it.each([
    ['library_busy', /Try again in a few minutes/],
    ['switch_needs_confirmation', /Something has changed since the check/],
  ])('says why it did not switch: %s', async (error, text) => {
    const user = await check();
    answer(`POST ${API}/switch`, { error }, 409);
    await user.click(screen.getByRole('button', { name: 'Switch to media folders' }));
    const question = within(screen.getByRole('alertdialog'));
    await user.click(question.getByRole('button', { name: 'Switch to media folders' }));
    expect(await question.findByText(text)).toBeVisible();
  });
});

describe('after the switch', () => {
  it('starts the searches again when an admin says so', async () => {
    const user = userEvent.setup();
    answer(`GET ${API}`, SWITCHED);
    answer(`POST ${API}/resume-searches`, { ...SWITCHED, searchesPaused: false, result: null });
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Start searches' }));
    expect(await screen.findByText(/still switch back to the media server/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start searches' })).toBeNull();
  });

  it('does not count titles that nothing looks for', async () => {
    answer(`GET ${API}`, SWITCHED);
    answer('GET /api/v1/root-folders', []);
    renderPage();
    expect(await screen.findByText(/No media folder, so Mediarr doesn’t search/)).toBeVisible();
    expect(screen.queryByText(/looks for 1 monitored title/)).toBeNull();
  });

  it('switches back after a question', async () => {
    const user = userEvent.setup();
    answer(`GET ${API}`, SWITCHED);
    answer(`POST ${API}/switch-back`, OLD);
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Switch back' }));
    const question = within(screen.getByRole('alertdialog'));
    await user.click(question.getByRole('button', { name: 'Switch back' }));
    expect(await screen.findByRole('button', { name: 'Check my library' })).toBeVisible();
    expect(requests.map(({ address }) => address)).toEqual([`POST ${API}/switch-back`]);
  });
});

describe('the notice on the other settings pages', () => {
  it.each([
    [OLD, /Plex and Jellyfin ends with the next version/],
    [SWITCHED, /searches are paused until/],
  ])('leads to the switch %#', async (source, text) => {
    answer(`GET ${API}`, source);
    renderPage('/settings/general');
    // The other parts of this test page say similar things.
    const link = await screen.findByRole('link', { name: /Go to the switch|See the result/ });
    expect(link).toHaveAttribute('href', '/settings/infrastructure');
    expect(link.parentElement).toHaveTextContent(text);
  });

  it('says nothing of media servers to a new install', async () => {
    answer(`GET ${API}`, NEW_INSTALL);
    renderPage('/settings/general');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.body).toHaveTextContent(/^$/);
  });
});
