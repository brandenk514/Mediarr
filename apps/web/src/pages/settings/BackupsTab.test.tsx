// Settings > Backups (#571). The real api client runs over a stubbed fetch,
// so the requests are what is checked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  DEFAULT_BACKUP_SCHEDULE,
  type BackupListItemDto,
  type BackupStatusDto,
  type UserDto,
} from '@mediarr/shared';
import { AuthProvider } from '../../lib/auth';
import BackupsTab from './BackupsTab';

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-11-02T12:00:00.000Z',
};
const API = '/api/v1/backups';
const NAME = 'backup-20261226T163000Z.dump';

const backup = (over: Partial<BackupListItemDto> = {}): BackupListItemDto => ({
  name: NAME,
  createdAt: '2026-12-26T16:30:00.000Z',
  sizeBytes: 5 * 1024 * 1024,
  mediarrVersion: '0.10.0',
  schemaVersion: 40,
  postgresVersion: '18.7',
  origin: 'manual',
  versionMatch: 'same',
  ...over,
});
const status = (over: Partial<BackupStatusDto> = {}): BackupStatusDto => ({
  running: false,
  queued: false,
  lastResult: null,
  warnings: [],
  timeZone: 'UTC',
  ...over,
});

type Answer = { status: number; body?: unknown };
const ok = (body: unknown): Answer => ({ status: 200, body });
let requests: { call: string; body: unknown }[];
let answers: Map<string, Answer>;
let me: UserDto;

beforeEach(() => {
  requests = [];
  me = ADMIN;
  answers = new Map<string, Answer>([
    [`GET ${API}`, ok([backup()])],
    [`GET ${API}/status`, ok(status())],
    [`GET ${API}/settings`, ok(DEFAULT_BACKUP_SCHEDULE)],
  ]);
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path === '/api/v1/auth/me') return Response.json({ user: me });
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (method !== 'GET') requests.push({ call: `${method} ${path}`, body });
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
        <BackupsTab />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

async function row(name: string) {
  const item = (await screen.findByText(name)).closest('li');
  if (!item) throw new Error(`no row for ${name}`);
  return within(item);
}

describe('the backups', () => {
  it('lists each with its size and version, and a plain link to download it', async () => {
    renderTab();
    const item = await row(NAME);
    expect(item.getByText('5.0 MB, Mediarr 0.10.0, made by hand')).toBeInTheDocument();
    const link = item.getByRole('link', { name: /^Download the backup of December 26, 2026/ });
    expect(link).toHaveAttribute('href', `${API}/${NAME}/download`);
    expect(link).toHaveAttribute('download', NAME);
    expect(screen.getByText(/Keep your CREDENTIAL_KEY somewhere else/)).toBeInTheDocument();
  });

  it('marks those of another version', async () => {
    answers.set(
      `GET ${API}`,
      ok([
        backup({ name: 'new', versionMatch: 'newer' }),
        backup({ name: 'old', versionMatch: 'older' }),
        backup({
          name: 'copied',
          versionMatch: 'unknown',
          mediarrVersion: null,
          origin: undefined,
        }),
      ]),
    );
    renderTab();
    expect((await row('new')).getByText(/newer Mediarr/)).toBeInTheDocument();
    expect((await row('old')).getByText(/older Mediarr/)).toBeInTheDocument();
    expect((await row('copied')).getByText('5.0 MB, version unknown')).toBeInTheDocument();
  });

  it('makes one, and shows that it runs', async () => {
    const user = userEvent.setup();
    answers.set(`POST ${API}`, { status: 202, body: { jobId: 'x' } });
    renderTab();
    await row(NAME);
    const button = screen.getByRole('button', { name: 'Back up now' });
    answers.set(`GET ${API}/status`, ok(status({ queued: true, running: true })));
    await user.click(button);
    expect(await screen.findByText(/is making a backup/)).toBeInTheDocument();
    // A second press must not ask for a second one.
    await user.click(button);
    expect(requests.map(({ call }) => call)).toEqual([`POST ${API}`]);
  });

  it('shows one that already runs, and one that waits, when the page opens', async () => {
    answers.set(`GET ${API}/status`, ok(status({ queued: true })));
    renderTab();
    expect(await screen.findByText(/starts as soon as another job/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back up now' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('says that the last one failed, and why', async () => {
    const lastResult = {
      at: '2026-12-27T03:00:00.000Z',
      ok: false,
      code: 'disk_full',
      origin: 'scheduled' as const,
    };
    answers.set(
      `GET ${API}/status`,
      ok(status({ lastResult, warnings: ['backup_dir_not_mounted'] })),
    );
    renderTab();
    expect(
      await screen.findByText(/^The scheduled backup of .* failed\. The disk is full\.$/),
    ).toBeInTheDocument();
    expect(screen.getByText(/deletes your backups/)).toBeInTheDocument();
  });

  it('deletes one only after asking', async () => {
    const user = userEvent.setup();
    renderTab();
    const item = await row(NAME);
    await user.click(item.getByRole('button', { name: /^Delete the backup of/ }));
    expect(requests).toEqual([]);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    );
    expect(await screen.findByText(/^Deleted the backup of December 26/)).toBeInTheDocument();
    expect(requests.map(({ call }) => call)).toEqual([`DELETE ${API}/${NAME}`]);
    expect(screen.queryByText(NAME)).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe('the schedule', () => {
  it('is off until one is chosen and saved', async () => {
    const user = userEvent.setup();
    const saved = { enabled: true, frequency: 'weekly', time: '03:00', dayOfWeek: 1, keep: 4 };
    answers.set(`PUT ${API}/settings`, ok(saved));
    renderTab();
    const when = await screen.findByLabelText('Automatic backups');
    expect(when).toHaveValue('off');
    expect(screen.queryByLabelText('Time')).not.toBeInTheDocument();

    await user.selectOptions(when, 'Every week');
    await user.selectOptions(screen.getByLabelText('Day'), 'Monday');
    expect(await screen.findByText(/server’s clock, which is set to UTC/)).toBeInTheDocument();
    const keep = screen.getByLabelText('How many to keep');
    await user.clear(keep);
    await user.type(keep, '0');
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    expect(screen.getByText('Enter a whole number of 1 or more.')).toBeInTheDocument();
    expect(requests).toEqual([]);

    await user.clear(keep);
    await user.type(keep, '4');
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    expect(await screen.findByText('The schedule is saved.')).toBeInTheDocument();
    expect(requests).toEqual([{ call: `PUT ${API}/settings`, body: saved }]);
  });

  it('can be turned off, whatever is in the hidden fields', async () => {
    const user = userEvent.setup();
    const on = { ...DEFAULT_BACKUP_SCHEDULE, enabled: true };
    answers.set(`GET ${API}/settings`, ok(on));
    answers.set(`PUT ${API}/settings`, ok(DEFAULT_BACKUP_SCHEDULE));
    renderTab();
    await user.clear(await screen.findByLabelText('How many to keep'));
    await user.selectOptions(screen.getByLabelText('Automatic backups'), 'Off');
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]?.body).toEqual(DEFAULT_BACKUP_SCHEDULE);
  });
});

it('is for admins only', async () => {
  me = { ...ADMIN, role: 'user' };
  renderTab();
  await waitFor(() => expect(screen.queryByRole('heading')).not.toBeInTheDocument());
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
