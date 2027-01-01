// Settings > Users (#599): who sees whom, and changing passwords. The real
// api client runs over a stubbed fetch, so the requests are what is checked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  DEFAULT_DISCOVER_SETTINGS,
  type DiscoverPreferencesDto,
  type UserDto,
} from '@mediarr/shared';
import { AuthProvider } from '../../lib/auth';
import UsersTab from './UsersTab';

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-11-02T12:00:00.000Z',
};
const SAM: UserDto = {
  id: 'u2',
  username: 'Sam',
  role: 'user',
  createdAt: '2026-11-09T12:00:00.000Z',
};

const DISCOVER: DiscoverPreferencesDto = {
  own: { releaseRegion: null, streamingRegion: null, languages: null },
  defaults: DEFAULT_DISCOVER_SETTINGS,
};

type Answer = { status: number; body?: unknown; headers?: Record<string, string> };
let requests: { method: string; path: string; body: unknown }[];
let users: UserDto[];
let hidden: string[];
let me: UserDto;
let answers: Record<string, Answer>;

beforeEach(() => {
  requests = [];
  users = [ADMIN, SAM];
  // Leaves out what everyone can choose for Discover, below the users.
  hidden = ['discover'];
  me = ADMIN;
  answers = {};
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (path === '/api/v1/auth/me') return Response.json({ user: me });
    if (path === '/api/v1/modules/visibility') return Response.json({ hidden });
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, path, body });
    if (path === '/api/v1/discover/preferences') return Response.json(DISCOVER);
    if (method === 'GET' && path === '/api/v1/books/ereaders')
      return Response.json({ sender: null, ereaders: [] });
    if (method === 'GET') return Response.json(users);
    const answer = answers[`${method} ${path}`] ?? { status: 204 };
    return answer.status === 204
      ? new Response(null, { status: 204 })
      : Response.json(answer.body, { status: answer.status, headers: answer.headers });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <UsersTab />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

async function row(name: string) {
  const item = (await screen.findByText(name)).closest('li');
  if (!item) throw new Error(`no row for ${name}`);
  return within(item);
}

const writes = () => requests.filter(({ method }) => method !== 'GET');

async function fill(user: UserEvent, own: string, next: string, confirm = next) {
  const dialog = within(screen.getByRole('dialog'));
  const [ownField, newField, confirmField] = [
    dialog.getByLabelText(/^(Current|Your) password$/),
    dialog.getByLabelText('New password'),
    dialog.getByLabelText('Confirm new password'),
  ];
  for (const [field, text] of [
    [ownField, own],
    [newField, next],
    [confirmField, confirm],
  ] as const) {
    await user.clear(field);
    await user.type(field, text);
  }
  await user.click(dialog.getByRole('button', { name: 'Change password' }));
  return { ownField, confirmField };
}

describe('who is in the list', () => {
  it('shows an admin everyone, with their role and when they joined', async () => {
    renderTab();
    expect((await row('admin')).getByText('You. Joined November 2, 2026.')).toBeVisible();
    const sam = await row('Sam');
    expect(sam.getByText('Joined November 9, 2026.')).toBeVisible();
    expect(sam.getByRole('combobox', { name: 'Role for Sam' })).toHaveValue('user');
    expect(screen.getByRole('heading', { name: 'Users' })).toBeVisible();
  });

  it.each([ADMIN, SAM])('lets $username choose regions and languages for Discover (#522)', async (user) => {
    me = user;
    hidden = [];
    renderTab();
    expect(await screen.findByRole('heading', { name: 'What Discover shows you' })).toBeVisible();
    expect(await screen.findByRole('combobox', { name: 'Original languages' })).toBeVisible();
  });

  it('shows everyone else only themselves, and never asks for the others', async () => {
    me = SAM;
    renderTab();
    expect((await row('Sam')).getByText('You. Joined November 9, 2026.')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Account' })).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit|Add user/ })).not.toBeInTheDocument();
    expect(requests).toEqual([]);
  });
});

describe('changing a password', () => {
  it('changes your own with the current one', async () => {
    const user = userEvent.setup();
    me = SAM;
    renderTab();
    const button = (await row('Sam')).getByRole('button', { name: 'Change password' });
    await user.click(button);
    expect(
      screen.getByText('This signs out your other devices. Your API tokens keep working.'),
    ).toBeVisible();
    await fill(user, 'old-password', 'new-password');

    expect(await screen.findByRole('status')).toHaveTextContent('Password changed');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(writes()).toEqual([
      {
        method: 'POST',
        path: '/api/v1/auth/password',
        body: { currentPassword: 'old-password', newPassword: 'new-password' },
      },
    ]);
  });

  it('sets someone else’s with the admin’s own, and says what it does', async () => {
    const user = userEvent.setup();
    renderTab();
    const sam = await row('Sam');
    await user.click(sam.getByRole('button', { name: 'Change password for Sam' }));
    expect(
      screen.getByText('This signs Sam out on every device. Their API tokens keep working.'),
    ).toBeVisible();
    await fill(user, 'admin-password', 'new-password');

    expect(await sam.findByRole('status')).toHaveTextContent('Password changed');
    expect(writes()).toEqual([
      {
        method: 'PUT',
        path: '/api/v1/users/u2/password',
        body: { adminPassword: 'admin-password', newPassword: 'new-password' },
      },
    ]);
  });

  it.each([
    ['admin', 'Change password for admin', 'Current password', 'current-password'],
    // The admin's own password is not the old one of Sam's account.
    ['Sam', 'Change password for Sam', 'Your password', 'off'],
  ])('tells password managers that %s’s password changes', async (name, button, own, hint) => {
    const user = userEvent.setup();
    renderTab();
    await user.click((await row(name)).getByRole('button', { name: button }));
    const dialog = screen.getByRole('dialog');
    const username = dialog.querySelector('[autocomplete="username"]');
    expect(username).toHaveValue(name);
    expect(username).not.toBeVisible();
    const ownField = within(dialog).getByLabelText(own);
    expect(ownField).toHaveAttribute('autocomplete', hint);
    expect(ownField).toHaveFocus();
  });

  it('sends nothing while the two new passwords differ', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(
      (await row('Sam')).getByRole('button', { name: 'Change password for Sam' }),
    );
    const { confirmField } = await fill(user, 'admin-password', 'new-password', 'new-passwort');
    expect(confirmField).toBeInvalid();
    expect(confirmField).toHaveAccessibleDescription('The two new passwords don’t match.');
    expect(confirmField).toHaveFocus();
    expect(writes()).toEqual([]);
  });

  it('marks the admin’s password as wrong, then says how long to wait', async () => {
    const user = userEvent.setup();
    const route = 'PUT /api/v1/users/u2/password';
    answers[route] = { status: 401, body: { error: 'invalid_credentials' } };
    renderTab();
    await user.click(
      (await row('Sam')).getByRole('button', { name: 'Change password for Sam' }),
    );
    const { ownField } = await fill(user, 'wrong', 'new-password');
    await waitFor(() => expect(ownField).toBeInvalid());
    expect(screen.getByText('That isn’t your password.')).toBeVisible();
    expect(ownField).toHaveFocus();

    answers[route] = {
      status: 429,
      body: { error: 'rate_limited' },
      headers: { 'retry-after': '850' },
    };
    await fill(user, 'wrong again', 'new-password');
    expect(await screen.findByText('Too many tries. Try again in 15 minutes.')).toBeVisible();
    expect(ownField).toBeValid();
  });
});

describe('editing a user', () => {
  it('changes the role', async () => {
    const user = userEvent.setup();
    answers['PUT /api/v1/users/u2/role'] = { status: 200, body: { ...SAM, role: 'admin' } };
    renderTab();
    await user.click((await row('Sam')).getByRole('button', { name: 'Edit Sam' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Role' }), 'Admin');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(writes()).toEqual([
      { method: 'PUT', path: '/api/v1/users/u2/role', body: { role: 'admin' } },
    ]);
  });

  it('deletes after asking, and moves the focus on', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click((await row('Sam')).getByRole('button', { name: 'Edit Sam' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    users = [ADMIN];
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(screen.queryByText('Sam')).not.toBeInTheDocument());
    expect(writes()).toEqual([{ method: 'DELETE', path: '/api/v1/users/u2', body: undefined }]);
    expect(screen.getByRole('button', { name: 'Add user' })).toHaveFocus();
  });

  it('does not offer to delete your own account', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click((await row('admin')).getByRole('button', { name: 'Edit admin' }));
    expect(screen.getByText('This is your own account, so you can’t delete it.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });
});
