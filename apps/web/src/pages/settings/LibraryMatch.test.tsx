// Matching an older library to the media folders (#648). The real api client
// runs over a stubbed fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { LibraryMatchDto, LibraryMatchCheck, LibraryMatchModule } from '@mediarr/shared';
import { LibraryMatchNotice } from './LibraryMatchNotice';
import { LibraryMatch } from './LibraryMatch';

const OLD: LibraryMatchDto = { step: 'match', matchedAt: null, result: null };
const NEW_INSTALL: LibraryMatchDto = { ...OLD, step: 'done' };
const GONE = { id: 'gone', title: 'Gone', year: 2001, files: 1, isMonitored: true };
const MOVIES: LibraryMatchModule = {
  moduleId: 'movies',
  files: 3,
  matched: 2,
  missing: { titles: 1, monitored: 1, items: [GONE] },
  newFiles: 4,
  unidentified: 1,
  waiting: 0,
};
const CHECK: LibraryMatchCheck = {
  modules: [MOVIES],
  folders: [
    { moduleId: 'movies', path: '/data/movies', files: 3, found: 2, mediaFolder: '/media/movies' },
  ],
  problems: [],
  findsNothing: false,
};
const MATCHED: LibraryMatchDto = {
  step: 'review',
  matchedAt: '2026-12-31T12:00:00.000Z',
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
const API = '/api/v1/library-match';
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
        <LibraryMatchNotice />
        <LibraryMatch />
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

describe('before the matching', () => {
  it('compares only when asked, and says what it found', async () => {
    await check();
    expect(screen.getByText('2 of 3 movies found')).toBeVisible();
    expect(screen.getByText('1 title without a file')).toBeVisible();
    expect(screen.getByText('4 files that aren’t in your library yet')).toBeVisible();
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

  it('matches after a question, and shows the result with the focus on it', async () => {
    const user = await check();
    answer(`POST ${API}`, MATCHED);
    await user.click(screen.getByRole('button', { name: 'Match my library' }));
    const question = within(screen.getByRole('alertdialog'));
    expect(question.getByText(/1 title has no file/)).toBeVisible();
    await user.click(question.getByRole('button', { name: 'Match my library' }));
    expect(await screen.findByText(/looks for 1 monitored title/)).toBeVisible();
    expect(requests).toEqual([{ address: `POST ${API}`, body: { acceptMissing: false, acceptNothingFound: false } }]);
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
    expect(screen.getByRole('button', { name: 'Match my library' })).toBeVisible();
  });

  it('asks to accept a folder that was not found', async () => {
    answer(`GET ${API}/check`, { ...CHECK, problems: [NOT_FOUND] });
    const user = await check();
    expect(screen.getByText(/nothing from \/data\/kids was found/)).toBeVisible();
    answer(`POST ${API}`, MATCHED);
    await user.click(screen.getByRole('button', { name: 'Match my library' }));
    await user.click(screen.getByRole('button', { name: 'Match all the same' }));
    await waitFor(() => expect(requests[0]?.body).toEqual({ acceptMissing: true, acceptNothingFound: false }));
  });

  it('goes on without files that are gone for good, after another question', async () => {
    answer(`GET ${API}/check`, {
      ...CHECK,
      problems: [{ code: 'nothing_found', moduleId: 'movies', path: null, isBlocking: false }],
      findsNothing: true,
    });
    const user = await check();
    expect(screen.getByText(/Your files were in \/data\/movies/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Match my library' })).toBeNull();
    answer(`POST ${API}`, MATCHED);
    await user.click(screen.getByRole('button', { name: 'Go on without these files' }));
    const question = within(screen.getByRole('alertdialog'));
    expect(question.getByText(/mount their folder and scan it first/)).toBeVisible();
    await user.click(question.getByRole('button', { name: 'Go on without these files' }));
    await waitFor(() =>
      expect(requests[0]?.body).toEqual({ acceptMissing: true, acceptNothingFound: true }),
    );
  });

  it.each([
    ['folder_unreachable', '/media/movies', /can’t reach \/media\/movies/],
    ['not_scanned', '/media/movies', /hasn’t been scanned completely/],
    ['scanning', '/media/movies', /still being scanned/],
    ['no_media_folder', null, /there is no media folder/],
  ])('does not offer it when: %s', async (code, path, text) => {
    answer(`GET ${API}/check`, {
      ...CHECK,
      problems: [{ code, moduleId: 'movies', path, isBlocking: true }],
    });
    await check();
    expect(screen.getByText('Your library can’t be matched yet')).toBeVisible();
    expect(screen.getByText(text)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Match my library' })).toBeNull();
  });

  it.each([
    ['library_busy', /Try again in a few minutes/],
    ['match_needs_confirmation', /Something has changed since the check/],
  ])('says why it did not go on: %s', async (error, text) => {
    const user = await check();
    answer(`POST ${API}`, { error }, 409);
    await user.click(screen.getByRole('button', { name: 'Match my library' }));
    const question = within(screen.getByRole('alertdialog'));
    await user.click(question.getByRole('button', { name: 'Match my library' }));
    expect(await question.findByText(text)).toBeVisible();
  });
});

describe('after the matching', () => {
  it('starts the searches again when an admin says so', async () => {
    const user = userEvent.setup();
    answer(`GET ${API}`, MATCHED);
    answer(`POST ${API}/start-searches`, { ...MATCHED, step: 'done', result: null });
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Start searches' }));
    await waitFor(() => expect(document.body).toHaveTextContent(/^$/));
    expect(requests.map(({ address }) => address)).toEqual([`POST ${API}/start-searches`]);
  });

  it('does not count titles that nothing looks for', async () => {
    answer(`GET ${API}`, MATCHED);
    answer('GET /api/v1/root-folders', []);
    renderPage();
    expect(await screen.findByText(/No media folder, so Mediarr doesn’t search/)).toBeVisible();
    expect(screen.queryByText(/looks for 1 monitored title/)).toBeNull();
  });
});

describe('the notice on the other settings pages', () => {
  it.each([
    [OLD, /still has to be matched to your media folders/],
    [MATCHED, /searches are paused until/],
  ])('leads to the matching %#', async (match, text) => {
    answer(`GET ${API}`, match);
    renderPage('/settings/general');
    // The other parts of this test page say similar things.
    const link = await screen.findByRole('link', { name: /Match my library|See the result/ });
    expect(link).toHaveAttribute('href', '/settings/infrastructure');
    expect(link.parentElement).toHaveTextContent(text);
  });

  it('says nothing to a new install', async () => {
    answer(`GET ${API}`, NEW_INSTALL);
    renderPage('/settings/general');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.body).toHaveTextContent(/^$/);
  });
});
