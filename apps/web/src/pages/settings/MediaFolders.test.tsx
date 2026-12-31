// The media folders in Settings > Infrastructure (#645). The real api client
// runs over a stubbed fetch, so the requests are what is checked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { LibraryScanDto, LibraryScanSettings, RootFolderDto, UserDto } from '@mediarr/shared';
import { AuthProvider } from '../../lib/auth';
import { ADD_MEDIA_FOLDER, useLibraryScans } from '../../lib/library-scans';
import { FindingNewFiles } from './FindingNewFiles';
import { MediaFolders } from './MediaFolders';
import { UnreachableFolders } from './UnreachableFolders';

const TS = '2026-12-01T12:00:00.000Z';
const ADMIN: UserDto = { id: 'u1', username: 'admin', role: 'admin', createdAt: TS };

const folder = (over: Partial<RootFolderDto>): RootFolderDto => ({
  id: 'tv',
  moduleId: 'tv',
  path: '/media/tv',
  createdAt: TS,
  state: 'writable',
  checkedAt: TS,
  ...over,
});
const MUSIC = folder({ id: 'music', moduleId: 'music', path: '/media/music' });

const NO_CHANGES = {
  files: 0,
  added: 0,
  changed: 0,
  moved: 0,
  restored: 0,
  missing: 0,
  unreadable: 0,
};
const scan = (over: Partial<LibraryScanDto>): LibraryScanDto => ({
  rootFolderId: 'tv',
  moduleId: 'tv',
  status: 'completed',
  reason: null,
  startedAt: TS,
  finishedAt: TS,
  completedAt: TS,
  counts: NO_CHANGES,
  waiting: false,
  progress: null,
  files: { identified: 27, unidentified: 0, ignored: 0, new: 0 },
  ...over,
});
const SETTINGS: LibraryScanSettings = {
  schedule: { enabled: true, frequency: 'daily', time: '04:00', dayOfWeek: 0 },
  watch: { enabled: true },
};

let requests: { address: string; body: unknown }[];
let answers: Map<string, { status: number; body?: unknown }>;
const ok = (body: unknown) => ({ status: 200, body });

beforeEach(() => {
  requests = [];
  answers = new Map([
    ['GET /api/v1/auth/me', ok({ user: ADMIN })],
    ['GET /api/v1/root-folders', ok([folder({}), MUSIC])],
    [
      'GET /api/v1/library-scans',
      ok({ scans: [scan({}), scan({ rootFolderId: 'music', moduleId: 'music' })] }),
    ],
    ['GET /api/v1/libraries', ok([])],
    ['GET /api/v1/library-scans/settings', ok(SETTINGS)],
    ['GET /api/v1/backups/status', ok({ timeZone: 'Europe/Amsterdam' })],
    ['POST /api/v1/library-scans', { status: 202, body: { jobs: [] } }],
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

function renderPage(state?: string) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AuthProvider>
        <MemoryRouter initialEntries={[{ pathname: '/', state }]}>
          <UnreachableFolders />
          <MediaFolders />
          <FindingNewFiles />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

const setScans = (...scans: LibraryScanDto[]) =>
  answers.set('GET /api/v1/library-scans', ok({ scans }));

describe('the list', () => {
  it('scans one folder, or all of them', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Scan now: /media/tv' }));
    expect(requests).toEqual([
      { address: 'POST /api/v1/library-scans', body: { rootFolderId: 'tv' } },
    ]);
    requests = [];
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Scan all now' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Scan all now' }));
    expect(requests.map(({ body }) => body)).toEqual([
      { rootFolderId: 'tv' },
      { rootFolderId: 'music' },
    ]);
  });

  it.each([
    [scan({ counts: { ...NO_CHANGES, added: 1 } }), /27 files in your library\. .*, 1 new/, 'Up to date'],
    [scan({ progress: { checked: 9, total: 30 } }), /Checked 9 of 30 files/, 'Scanning'],
    // More than there were: the total would be wrong.
    [scan({ progress: { checked: 31, total: 30 } }), /Checked 31 files/, 'Scanning'],
    [scan({ waiting: true }), /Waiting for another scan/, null],
    [scan({ files: { identified: 3, unidentified: 2, ignored: 1, new: 0 } }), /3 files/, '2 unmatched'],
    [scan({ status: null, completedAt: null, finishedAt: null }), /Not scanned yet/, null],
    [scan({ status: 'stopped', reason: 'stopped_by_admin' }), /was stopped/, null],
  ])('says how it stands %#', async (now, facts, status) => {
    answers.set('GET /api/v1/root-folders', ok([folder({})]));
    setScans(now);
    renderPage();
    expect(await screen.findByText(facts)).toBeVisible();
    if (status !== null) expect(screen.getByText(status)).toBeVisible();
    else expect(screen.queryByText('Up to date')).toBeNull();
  });

  it('does not call a folder up to date that could not be checked', async () => {
    answers.set('GET /api/v1/root-folders', ok([folder({ state: 'unknown', checkedAt: null })]));
    setScans(scan({}));
    renderPage();
    expect(await screen.findByText('Not checked')).toBeVisible();
    expect(screen.getByText(/couldn’t check this folder yet/)).toBeVisible();
    expect(screen.queryByText('Up to date')).toBeNull();
  });

  it('can scan again after a scan that was cut off', async () => {
    const user = userEvent.setup();
    answers.set('GET /api/v1/root-folders', ok([folder({})]));
    setScans(scan({ status: 'stopped', reason: 'internal_error', finishedAt: null }));
    renderPage();
    expect(await screen.findByText(/The last scan failed/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Scan now: /media/tv' }));
    expect(requests).toHaveLength(1);
  });

  it('leads to the files without a title', async () => {
    setScans(scan({ files: { identified: 3, unidentified: 2, ignored: 0, new: 0 } }));
    renderPage();
    expect(await screen.findByRole('link', { name: '2 unmatched' })).toHaveAttribute(
      'href',
      '/settings/unmatched?list=tv',
    );
  });

  it('says that new files are looked up, but not those of a type that gets no titles', async () => {
    const files = { identified: 0, unidentified: 1, ignored: 0, new: 600 };
    answers.set(
      'GET /api/v1/root-folders',
      ok([
        folder({ id: 'audiobooks', moduleId: 'audiobooks', path: '/media/audiobooks' }),
        folder({}),
      ]),
    );
    setScans(
      scan({ files: { ...files, unidentified: 0 } }),
      scan({ rootFolderId: 'audiobooks', moduleId: 'audiobooks', files }),
    );
    renderPage();
    expect(await screen.findByText('Looking up 600')).toBeVisible();
    expect(screen.getByText('Up to date')).toBeVisible();
    expect(screen.queryByText('1 unmatched')).toBeNull();
  });

  it('asks often only while files are being looked up', async () => {
    const asked = async (moduleId: LibraryScanDto['moduleId']) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      setScans(scan({ moduleId, files: { identified: 0, unidentified: 0, ignored: 0, new: 600 } }));
      const { result, unmount } = renderHook(() => useLibraryScans(), {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      const [query] = client.getQueryCache().getAll();
      const { refetchInterval } = query!.observers[0]!.options;
      unmount();
      return typeof refetchInterval === 'function' ? refetchInterval(query!) : refetchInterval;
    };
    expect(await asked('tv')).toBe(2_000);
    expect(await asked('audiobooks')).toBe(30_000);
  });

  it('asks before it takes many files for gone', async () => {
    const user = userEvent.setup();
    setScans(
      scan({
        rootFolderId: 'music',
        moduleId: 'music',
        status: 'stopped',
        reason: 'many_missing',
        counts: { ...NO_CHANGES, missing: 31 },
        files: { identified: 110, unidentified: 5, ignored: 0, new: 0 },
      }),
    );
    answers.set('POST /api/v1/library-scans/music/confirm-missing', { status: 202, body: {} });
    renderPage();
    expect(
      await screen.findByText('31 of 115 music files are gone from /media/music'),
    ).toBeVisible();
    expect(screen.getByText('Waiting for you')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'They are really gone: /media/music' }));
    expect(requests.map(({ address }) => address)).toEqual([
      'POST /api/v1/library-scans/music/confirm-missing',
    ]);
  });
});

it('checks a folder that is out of reach again, and scans it once it is back', async () => {
  const user = userEvent.setup();
  const away = folder({ state: 'not_found' });
  answers.set('GET /api/v1/root-folders', ok([away]));
  answers.set('POST /api/v1/root-folders/tv/check', ok(away));
  renderPage();
  expect(await screen.findByText('Mediarr can’t reach /media/tv')).toBeVisible();
  const again = screen.getByRole('button', { name: 'Check again: /media/tv' });
  await user.click(again);
  expect(await screen.findByRole('alert')).toHaveTextContent(/There is no such folder/);
  expect(requests).toHaveLength(1);

  answers.set('GET /api/v1/root-folders', ok([folder({})]));
  answers.set('POST /api/v1/root-folders/tv/check', ok(folder({})));
  await user.click(again);
  await waitFor(() => expect(screen.queryByText('Mediarr can’t reach /media/tv')).toBeNull());
  expect(requests.at(-1)).toEqual({
    address: 'POST /api/v1/library-scans',
    body: { rootFolderId: 'tv' },
  });
});

it('does not take a folder for back that could not be checked again', async () => {
  const user = userEvent.setup();
  const unknown = folder({ state: 'unknown', checkedAt: null });
  answers.set('GET /api/v1/root-folders', ok([folder({ state: 'unresponsive' })]));
  answers.set('POST /api/v1/root-folders/tv/check', ok(unknown));
  renderPage();
  const again = await screen.findByRole('button', { name: 'Check again: /media/tv' });
  answers.set('GET /api/v1/root-folders', ok([unknown]));
  await user.click(again);
  expect(await screen.findByRole('alert')).toHaveTextContent(/couldn’t check this folder yet/);
  expect(screen.getByText('Mediarr can’t reach /media/tv')).toBeVisible();
  expect(requests.map(({ address }) => address)).toEqual(['POST /api/v1/root-folders/tv/check']);
});

it('does not check a path while it is being saved', async () => {
  const user = userEvent.setup();
  let finishSave!: () => void;
  const saving = new Promise<void>((resolve) => {
    finishSave = resolve;
  });
  answers.set('POST /api/v1/root-folders', { status: 409, body: { error: 'path_conflict' } });
  const answerAtOnce = fetch;
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST' && path === '/api/v1/root-folders') await saving;
    return answerAtOnce(path, init);
  });
  renderPage(ADD_MEDIA_FOLDER);
  const dialog = within(await screen.findByRole('dialog', { name: 'Add media folder' }));
  await user.type(dialog.getByLabelText('Path'), '/media/x');
  await user.click(dialog.getByRole('button', { name: 'Add media folder' }));
  const check = dialog.getByRole('button', { name: 'Check folder' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  await user.click(check);
  finishSave();
  // The save still says how it went.
  expect(await dialog.findByText(/has this path already/)).toBeVisible();
  expect(requests.map(({ address }) => address)).toEqual(['POST /api/v1/root-folders']);
});

it('checks a path before it is saved, from Home’s "Add a media folder"', async () => {
  const user = userEvent.setup();
  answers.set('POST /api/v1/root-folders/check', ok({ path: '/media/x', state: 'not_found' }));
  answers.set('POST /api/v1/root-folders', { status: 201, body: folder({}) });
  renderPage(ADD_MEDIA_FOLDER);
  const dialog = within(await screen.findByRole('dialog', { name: 'Add media folder' }));
  await user.type(dialog.getByLabelText('Path'), '/media/x');
  await user.click(dialog.getByRole('button', { name: 'Check folder' }));
  expect(await dialog.findByText(/There is no such folder/)).toBeVisible();

  // What was said about the old path goes with it.
  await user.type(dialog.getByLabelText('Path'), 'y');
  expect(dialog.queryByText(/There is no such folder/)).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Add media folder' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(requests.at(-1)).toEqual({
    address: 'POST /api/v1/root-folders',
    body: { moduleId: 'tv', path: '/media/xy' },
  });
});

describe('finding new files', () => {
  it('saves the schedule and the switch', async () => {
    const user = userEvent.setup();
    const next = {
      schedule: { ...SETTINGS.schedule, frequency: 'weekly', dayOfWeek: 6 },
      watch: { enabled: false },
    };
    answers.set('PUT /api/v1/library-scans/settings', ok(next));
    renderPage();
    await user.selectOptions(
      await screen.findByLabelText('Scan every media folder'),
      'Every week',
    );
    await user.selectOptions(screen.getByLabelText('Day'), 'Saturday');
    expect(await screen.findByText(/Europe\/Amsterdam/)).toBeVisible();
    await user.click(screen.getByRole('switch', { name: 'Watch the folders for changes' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Your changes are saved.')).toBeVisible();
    expect(requests).toEqual([{ address: 'PUT /api/v1/library-scans/settings', body: next }]);
  });

  it('hides the time when only an admin starts a scan', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.selectOptions(
      await screen.findByLabelText('Scan every media folder'),
      'Only when I start it',
    );
    expect(screen.queryByLabelText('Time')).toBeNull();
  });
});

it('offers audiobooks only to a folder that is one already', async () => {
  const user = userEvent.setup();
  const audiobooks = folder({ id: 'audio', moduleId: 'audiobooks', path: '/media/audio' });
  answers.set('GET /api/v1/root-folders', ok([audiobooks]));
  renderPage(ADD_MEDIA_FOLDER);
  const types = async (dialogName: string) => {
    const dialog = within(await screen.findByRole('dialog', { name: dialogName }));
    const type = dialog.getByRole('combobox', { name: 'Media type' });
    return {
      type,
      names: within(type)
        .getAllByRole('option')
        .map(({ textContent }) => textContent),
    };
  };
  expect((await types('Add media folder')).names).toEqual(['TV', 'Movies', 'Music', 'Books']);

  await user.keyboard('{Escape}');
  await user.click(await screen.findByRole('button', { name: 'Edit /media/audio' }));
  const edited = await types('Edit media folder');
  expect(edited.names).toContain('Audiobooks');
  expect(edited.type).toHaveValue('audiobooks');
});
