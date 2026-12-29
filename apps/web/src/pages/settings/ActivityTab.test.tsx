// Settings > Activity (#600). The real api client runs over a stubbed fetch,
// so the requests are what is checked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ClientDownloadDto, DownloadImportDto, UserDto } from '@mediarr/shared';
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

type Answer = { status: number; body?: unknown };
let requests: string[];
let answers: Map<string, Answer>;
let me: UserDto;

const C1 = '/api/v1/download-clients/c1/torrents';
const C2 = '/api/v1/download-clients/c2/torrents';
const ok = (body: unknown): Answer => ({ status: 200, body });

beforeEach(() => {
  requests = [];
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
    ['GET /api/v1/modules/visibility', ok({ hidden: ['music'] })],
  ]);
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path === '/api/v1/auth/me') return Response.json({ user: me });
    if (method !== 'GET') requests.push(`${method} ${path}`);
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
    for (const path of ['tv', 'books/regrade'])
      answers.set(`POST /api/v1/${path}`, { status: 202, body: { jobId: 'x' } });
    answers.set('POST /api/v1/movies/metadata/refresh', {
      status: 503,
      body: { error: 'provider_not_configured' },
    });
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Import library: TV' }));
    expect(await screen.findByText(/is importing this library/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Check quality again: Books' }));
    expect(await screen.findByText(/is checking the quality/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Refresh details: Movies' }));
    expect(await screen.findByText(/no details to refresh/)).toBeInTheDocument();
    expect(requests).toEqual([
      'POST /api/v1/tv',
      'POST /api/v1/books/regrade',
      'POST /api/v1/movies/metadata/refresh',
    ]);
    expect(screen.queryByRole('button', { name: /Refresh details: Books/ })).toBeNull();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Import library: Music/ })).toBeNull(),
    );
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
