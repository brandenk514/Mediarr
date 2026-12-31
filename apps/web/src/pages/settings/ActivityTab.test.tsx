// Settings > Activity (#600). The real api client runs over a stubbed fetch,
// so the requests are what is checked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ClientDownloadDto, DownloadImportDto, LibraryScanDto, UserDto } from '@mediarr/shared';
import { AuthProvider } from '../../lib/auth';
import ActivityTab from './ActivityTab';

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-11-02T12:00:00.000Z',
};

const download = (over: Partial<ClientDownloadDto>): ClientDownloadDto => ({
  id: 'h1',
  name: 'Show.S01E01',
  progress: 0.879,
  status: 'downloading',
  category: 'mediarr-tv',
  downloadPath: null,
  addedAt: null,
  completedAt: null,
  ratio: 0.14,
  moduleId: 'tv',
  startedByMediarr: true,
  isImported: false,
  ...over,
});

const imported = (over: Partial<DownloadImportDto>): DownloadImportDto =>
  ({
    id: 'i1',
    clientId: 'c1',
    torrentId: 'h1',
    name: 'Show.S01E01',
    moduleId: 'tv',
    status: 'imported',
    reason: null,
    filesImported: 1,
    filesSkipped: 0,
    createdAt: '2026-12-01T12:00:00.000Z',
    ...over,
  }) as DownloadImportDto;

const scanOf = (over: Partial<LibraryScanDto>): LibraryScanDto => ({
  rootFolderId: 'rf-1',
  moduleId: 'tv',
  status: 'completed',
  reason: null,
  startedAt: null,
  finishedAt: null,
  completedAt: null,
  counts: { files: 0, added: 0, changed: 0, moved: 0, restored: 0, missing: 0, unreadable: 0 },
  waiting: false,
  progress: null,
  files: { identified: 0, unidentified: 0, ignored: 0, new: 0 },
  ...over,
});

type Answer = { status: number; body?: unknown };
let requests: string[];
/** Everything that was read. */
let asked: string[];
let answers: Map<string, Answer>;
let me: UserDto;

const C1 = '/api/v1/download-clients/c1/torrents';
const C2 = '/api/v1/download-clients/c2/torrents';
const ok = (body: unknown): Answer => ({ status: 200, body });

beforeEach(() => {
  requests = [];
  asked = [];
  me = ADMIN;
  answers = new Map<string, Answer>([
    [
      'GET /api/v1/download-clients',
      ok([
        { id: 'c1', name: 'Transmission' },
        { id: 'c2', name: 'Deluge' },
      ]),
    ],
    [`GET ${C1}`, ok([download({})])],
    [`GET ${C2}`, ok([])],
    ['GET /api/v1/download-imports?limit=50', ok({ imports: [] })],
    [
      'GET /api/v1/modules',
      ok(['tv', 'movies', 'music', 'books'].map((id) => ({ id, displayName: id }))),
    ],
    ['GET /api/v1/library-scans', ok({ scans: [] })],
    ['GET /api/v1/root-folders', ok([])],
    ['GET /api/v1/modules/visibility', ok({ hidden: ['music'] })],
  ]);
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path === '/api/v1/auth/me') return Response.json({ user: me });
    if (method === 'GET') asked.push(path);
    else requests.push(`${method} ${path}`);
    const answer = answers.get(`${method} ${path}`) ?? { status: 204 };
    return answer.status === 204
      ? new Response(null, { status: 204 })
      : Response.json(answer.body, { status: answer.status });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderTab() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AuthProvider>
        <ActivityTab />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

async function row(name: string) {
  const item = (await screen.findByText(name)).closest('li');
  if (!item) throw new Error(`no row for ${name}`);
  return within(item);
}

describe('downloads', () => {
  it('says what each download is doing', async () => {
    answers.set(
      `GET ${C2}`,
      ok([
        download({
          id: 'h2',
          name: 'linux.iso',
          progress: 1,
          status: 'seeding',
          ratio: undefined,
          moduleId: null,
          startedByMediarr: false,
        }),
      ]),
    );
    renderTab();
    const show = await row('Show.S01E01');
    expect(show.getByText('Transmission, 87% done, ratio 0.1, for TV')).toBeInTheDocument();
    expect(show.getByText('Downloading')).toBeInTheDocument();
    const iso = await row('linux.iso');
    expect(iso.getByText('Deluge, finished, not started by Mediarr')).toBeInTheDocument();
    expect(iso.getByText('Seeding')).toBeInTheDocument();
  });

  it('lists the other clients when one does not answer', async () => {
    answers.set(`GET ${C2}`, { status: 502, body: { error: 'unreachable' } });
    renderTab();
    await row('Show.S01E01');
    expect(await screen.findByText(/Deluge isn’t answering/)).toBeInTheDocument();
  });

  it('pauses one and resumes a paused one', async () => {
    const user = userEvent.setup();
    renderTab();
    const pause = await screen.findByRole('button', { name: 'Pause Show.S01E01' });
    answers.set(`GET ${C1}`, ok([download({ status: 'paused' })]));
    await user.click(pause);
    await user.click(await screen.findByRole('button', { name: 'Resume Show.S01E01' }));
    await waitFor(() => expect(requests).toEqual([`POST ${C1}/h1/pause`, `POST ${C1}/h1/resume`]));
  });

  it('removes one only after asking, and says that its files stay', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Remove Show.S01E01' }));
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText(/Its files are not deleted/)).toBeInTheDocument();
    expect(dialog.getByText(/may look for another release/)).toBeInTheDocument();
    expect(dialog.queryByText(/didn’t start/)).not.toBeInTheDocument();
    expect(requests).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Removed “Show.S01E01” from Transmission.')).toBeInTheDocument();
    expect(requests).toEqual([`DELETE ${C1}/h1`]);
    expect(screen.queryByText('Show.S01E01')).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('says so before it removes one that Mediarr did not start', async () => {
    const user = userEvent.setup();
    answers.set(`GET ${C1}`, ok([download({ startedByMediarr: false })]));
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Remove Show.S01E01' }));
    expect(
      within(screen.getByRole('alertdialog')).getByText('Mediarr didn’t start this download.'),
    ).toBeInTheDocument();
  });

  it('keeps the row and says why when removing fails', async () => {
    const user = userEvent.setup();
    answers.set(`DELETE ${C1}/h1`, { status: 502, body: { error: 'timeout' } });
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Remove Show.S01E01' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
    );
    const show = await row('Show.S01E01');
    expect(await show.findByText(/That didn’t work. Transmission isn’t/)).toBeInTheDocument();
  });

  it('says that a finished one is not imported yet, unless it is', async () => {
    const user = userEvent.setup();
    const finished = { progress: 1, status: 'seeding', startedByMediarr: false } as const;
    answers.set(
      `GET ${C1}`,
      ok([
        download({ ...finished, id: 'h1', name: 'New' }),
        download({ ...finished, id: 'h2', name: 'Imported', isImported: true }),
        download({ ...finished, id: 'h3', name: 'linux.iso', moduleId: null }),
      ]),
    );
    renderTab();
    for (const [name, warns] of [['New', true], ['Imported', false], ['linux.iso', false]] as const) {
      await user.click(await screen.findByRole('button', { name: `Remove ${name}` }));
      const dialog = within(screen.getByRole('alertdialog'));
      expect(dialog.queryAllByText(/hasn’t imported it/)).toHaveLength(warns ? 1 : 0);
      await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    }
  });

  it('resumes one that an error stopped, and pauses one that still runs', async () => {
    const user = userEvent.setup();
    answers.set(
      `GET ${C1}`,
      ok([
        download({ id: 'h1', name: 'Disk full', status: 'error', isStopped: true }),
        download({ id: 'h2', name: 'Tracker down', status: 'error' }),
      ]),
    );
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Resume Disk full' }));
    await user.click(screen.getByRole('button', { name: 'Pause Tracker down' }));
    await waitFor(() => expect(requests).toEqual([`POST ${C1}/h1/resume`, `POST ${C1}/h2/pause`]));
  });

  it('keeps a paused one in view when it goes down a long list', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 25 }, (_, n) =>
      download({ id: `h${n}`, name: `Show ${String(n).padStart(2, '0')}` }),
    );
    answers.set(`GET ${C1}`, ok(many));
    renderTab();
    const pause = await screen.findByRole('button', { name: 'Pause Show 00' });
    answers.set(`GET ${C1}`, ok([{ ...many[0], status: 'paused' }, ...many.slice(1)]));
    await user.click(pause);
    expect(await screen.findByRole('button', { name: 'Resume Show 00' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Show 4 more' })).toBeInTheDocument();
  });

  describe('while polling', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const polls = () => asked.filter((path) => path === C1).length;

    it('keeps the list and an open question when a client misses one', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderTab();
      await user.click(await screen.findByRole('button', { name: 'Remove Show.S01E01' }));
      answers.set(`GET ${C1}`, { status: 502, body: { error: 'timeout' } });
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(await screen.findByText(/Transmission isn’t answering/)).toBeInTheDocument();
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(screen.getByText('Show.S01E01')).toBeInTheDocument();
      const before = polls();
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(polls()).toBeGreaterThan(before);
    });

    it('does not sign in again and again with a password that was refused', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      answers.set(`GET ${C1}`, { status: 502, body: { error: 'unauthorized' } });
      renderTab();
      await screen.findByText(/Transmission refused the username or password/);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(polls()).toBe(1);
      answers.set(`GET ${C1}`, ok([download({})]));
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('Show.S01E01')).toBeInTheDocument();
      expect(screen.queryByText(/refused the username/)).not.toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(polls()).toBeGreaterThan(2);
    });
  });

  it('says how to start when there is no client', async () => {
    answers.set('GET /api/v1/download-clients', ok([]));
    renderTab();
    expect(await screen.findByText(/There is no download client yet/)).toBeInTheDocument();
  });
});

describe('recent imports', () => {
  const FAILED = imported({
    id: 'i2',
    name: 'Broken',
    status: 'failed',
    reason: 'io_error',
    filesImported: 0,
  });

  it('checks the downloads on request', async () => {
    const user = userEvent.setup();
    answers.set('POST /api/v1/download-imports/sweep', {
      status: 202,
      body: { jobId: 'download-import' },
    });
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Check downloads now' }));
    expect(await screen.findByText(/is checking your download clients/)).toBeInTheDocument();
  });

  it('offers to try only failed ones again, and tells how that went', async () => {
    const user = userEvent.setup();
    answers.set(
      'GET /api/v1/download-imports?limit=50',
      ok({ imports: [imported({ name: 'Good' }), FAILED] }),
    );
    answers.set('POST /api/v1/download-imports/i2/retry', ok(FAILED));
    renderTab();
    expect((await row('Good')).queryByRole('button')).not.toBeInTheDocument();
    expect((await row('Good')).getByText(/^TV, 1 file, /)).toBeInTheDocument();
    const retry = (await row('Broken')).getByRole('button');
    await user.click(retry);
    expect(
      await screen.findByText('“Broken” could not be imported this time either.'),
    ).toBeInTheDocument();

    answers.set('POST /api/v1/download-imports/i2/retry', {
      status: 409,
      body: { error: 'torrent_gone' },
    });
    await user.click((await row('Broken')).getByRole('button'));
    expect(await screen.findByText(/no longer in its client/)).toBeInTheDocument();
  });

  it('says when a retry takes long, until the row has its outcome', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      answers.set('GET /api/v1/download-imports?limit=50', ok({ imports: [FAILED] }));
      answers.set('POST /api/v1/download-imports/i2/retry', { status: 202, body: { isRunning: true } });
      renderTab();
      await user.click((await row('Broken')).getByRole('button'));
      expect(await screen.findByText(/This import takes a while/)).toBeInTheDocument();

      // Asked once more, the import that is in the way is this one.
      answers.set('POST /api/v1/download-imports/i2/retry', {
        status: 409,
        body: { error: 'import_running' },
      });
      await user.click((await row('Broken')).getByRole('button'));
      await waitFor(() => expect(requests).toHaveLength(2));
      expect(screen.getByText(/This import takes a while/)).toBeInTheDocument();
      expect(screen.queryByText(/Another import is running/)).not.toBeInTheDocument();

      const done = { ...FAILED, status: 'imported', reason: null, createdAt: '2026-12-02T12:00:00.000Z' };
      answers.set('GET /api/v1/download-imports?limit=50', ok({ imports: [done] }));
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(await screen.findByText('Imported')).toBeInTheDocument();
      expect(screen.queryByText(/This import takes a while/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows ten and the rest on request', async () => {
    const user = userEvent.setup();
    answers.set(
      'GET /api/v1/download-imports?limit=50',
      ok({
        imports: Array.from({ length: 12 }, (_, n) => imported({ id: `i${n}`, name: `File ${n}` })),
      }),
    );
    renderTab();
    await row('File 9');
    expect(screen.queryByText('File 10')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show older imports' }));
    expect(screen.getByText('File 11')).toBeInTheDocument();
  });
});

describe('library jobs', () => {
  it('starts a job, for the kinds of media that are shown', async () => {
    const user = userEvent.setup();
    answers.set('POST /api/v1/library-scans', { status: 202, body: { jobs: [] } });
    answers.set('POST /api/v1/books/regrade', { status: 202, body: { jobId: 'x' } });
    answers.set('POST /api/v1/movies/metadata/refresh', {
      status: 503,
      body: { error: 'provider_not_configured' },
    });
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Scan folders: TV' }));
    expect(await screen.findByText(/is looking for new files/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Check quality again: Books' }));
    expect(await screen.findByText(/is checking the quality/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Refresh details: Movies' }));
    expect(await screen.findByText(/no details to refresh/)).toBeInTheDocument();
    expect(requests).toEqual([
      'POST /api/v1/library-scans',
      'POST /api/v1/books/regrade',
      'POST /api/v1/movies/metadata/refresh',
    ]);
    expect(screen.queryByRole('button', { name: /Refresh details: Books/ })).toBeNull();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Scan folders: Music/ })).toBeNull(),
    );
  });
});

describe('running scans', () => {
  it('shows how far a scan is, stops it, and says so once it has ended', async () => {
    const user = userEvent.setup();
    const tv = scanOf({ progress: { checked: 40, total: 120 }, status: 'running' });
    answers.set('GET /api/v1/library-scans', ok({ scans: [tv] }));
    answers.set('POST /api/v1/library-scans/rf-1/stop', { status: 202, body: {} });
    renderTab();
    expect(await screen.findByText('Checked 40 of 120 files')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Stop scanning TV' }));
    expect(requests).toEqual(['POST /api/v1/library-scans/rf-1/stop']);
    // The server still finishes the file it is at.
    expect(screen.getByText('Checked 40 of 120 files')).toBeVisible();
    expect(screen.queryByText(/The scan is stopped/)).toBeNull();

    answers.set(
      'GET /api/v1/library-scans',
      ok({ scans: [scanOf({ status: 'stopped', reason: 'stopped_by_admin' })] }),
    );
    expect(
      await screen.findByText(/The scan is stopped/, undefined, { timeout: 4000 }),
    ).toBeVisible();
    expect(screen.queryByText('Checked 40 of 120 files')).toBeNull();
  });

  it.each([
    [
      'says when it had ended just before',
      { progress: { checked: 119, total: 120 }, status: 'running', startedAt: '2026-12-01T12:00:00.000Z' },
      { startedAt: '2026-12-01T12:00:00.000Z' },
      /ended before it could be stopped/,
    ],
    ['takes a waiting one off the list', { waiting: true }, {}, /The scan is stopped/],
    [
      'says when a waiting one ran after all',
      { waiting: true },
      { startedAt: '2026-12-01T12:00:00.000Z' },
      /ended before it could be stopped/,
    ],
  ] as const)('%s', async (_name, before, after, message) => {
    const user = userEvent.setup();
    answers.set('GET /api/v1/library-scans', ok({ scans: [scanOf(before)] }));
    answers.set('POST /api/v1/library-scans/rf-1/stop', { status: 202, body: {} });
    renderTab();
    const stop = await screen.findByRole('button', { name: 'Stop scanning TV' });
    answers.set('GET /api/v1/library-scans', ok({ scans: [scanOf(after)] }));
    await user.click(stop);
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.getAllByText(/ended before|is stopped/)).toHaveLength(1);
  });

  it('is not there without one', async () => {
    renderTab();
    await screen.findByRole('button', { name: 'Scan folders: TV' });
    expect(screen.queryByRole('heading', { name: 'Scanning now' })).toBeNull();
  });
});

it('is for admins only', async () => {
  me = { ...ADMIN, role: 'user' };
  renderTab();
  await waitFor(() =>
    expect(screen.queryByRole('heading', { name: 'Downloads' })).not.toBeInTheDocument(),
  );
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
