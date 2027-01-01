// The mail server and the e-readers in Settings (#442). The real api client
// runs over a stubbed fetch, so the requests are what is checked.
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { EmailSettingsDto, EreadersDto, SharedEreaderDto } from '@mediarr/shared';
import { EmailSettings } from './EmailSettings';
import { OwnEreaders, SharedEreaders } from './Ereaders';

const SAVED: EmailSettingsDto = {
  host: 'mail.example.com',
  port: 587,
  encryption: 'starttls',
  username: 'bookworm',
  sender: 'mediarr@example.com',
  maxAttachmentMb: 25,
};

let requests: { method: string; path: string; body: unknown }[];
let answers: Map<string, () => Response>;
let settings: EmailSettingsDto | null;
let own: EreadersDto;
let shared: SharedEreaderDto[];
let hidden: string[];

beforeEach(() => {
  requests = [];
  answers = new Map();
  settings = null;
  own = { sender: 'mediarr@example.com', ereaders: [] };
  shared = [];
  hidden = [];
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
      if (path === '/api/v1/email/settings') return Response.json({ settings });
      if (path === '/api/v1/books/ereaders') return Response.json(own);
      if (path === '/api/v1/books/shared-ereaders') return Response.json(shared);
      if (path === '/api/v1/modules/visibility') return Response.json({ hidden });
      return Response.json([
        { id: 'u1', username: 'admin', role: 'admin', createdAt: '2026-11-02T12:00:00.000Z' },
        { id: 'u2', username: 'Sam', role: 'user', createdAt: '2026-11-02T12:00:00.000Z' },
      ]);
    }
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, path, body });
    return answers.get(`${method} ${path}`)?.() ?? new Response(null, { status: 204 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function show(section: ReactNode) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {section}
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

describe('email', () => {
  it('is set up, with the usual port for the encryption', async () => {
    const user = show(<EmailSettings />);
    await user.click(await screen.findByRole('button', { name: 'Set up email' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Email' }));

    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Check the inputs');
    expect(requests).toEqual([]);

    await user.type(dialog.getByLabelText('Mail server'), 'mail.example.com');
    await user.selectOptions(dialog.getByLabelText('Encryption'), 'tls');
    expect(dialog.getByLabelText('Port')).toHaveValue('465');
    await user.type(dialog.getByLabelText('Username'), 'bookworm');
    await user.type(dialog.getByLabelText('Password'), 'pass phrase');
    await user.type(dialog.getByLabelText('Sender address'), 'mediarr@example.com');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests).toEqual([
      {
        method: 'PUT',
        path: '/api/v1/email/settings',
        body: { ...SAVED, encryption: 'tls', port: 465, password: 'pass phrase' },
      },
    ]);
  });

  it('is tried with what is in the form, and says what is wrong', async () => {
    settings = SAVED;
    answers.set('POST /api/v1/email/test', () =>
      Response.json({ ok: false, reason: 'sign_in_failed' }),
    );
    const user = show(<EmailSettings />);
    await user.click(await screen.findByRole('button', { name: 'Edit Email' }));
    await user.click(screen.getByRole('button', { name: 'Send a test message' }));
    expect(await screen.findByText(/refused the username or password/)).toBeInTheDocument();
    // No password in it: the server uses the stored one.
    expect(requests[0]!.body).toEqual(SAVED);
  });

  it('asks for the password again for another server, and warns without encryption', async () => {
    settings = SAVED;
    answers.set('PUT /api/v1/email/settings', () =>
      Response.json({ error: 'credential_required' }, { status: 400 }),
    );
    const user = show(<EmailSettings />);
    await user.click(await screen.findByRole('button', { name: 'Edit Email' }));
    await user.selectOptions(screen.getByLabelText('Encryption'), 'none');
    expect(screen.getByText(/can be read on the way/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Enter the password again/)).toBeInTheDocument();
  });

  it('is turned off', async () => {
    settings = SAVED;
    const user = show(<EmailSettings />);
    await user.click(await screen.findByRole('button', { name: 'Edit Email' }));
    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests.map(({ method }) => method)).toEqual(['DELETE']);
  });
});

describe('own e-readers', () => {
  it('are added, and a Kindle says which sender to approve', async () => {
    own.ereaders = [{ id: 'r1', name: 'My Kindle', address: 'me@kindle.com' }];
    const user = show(<OwnEreaders />);
    expect(await screen.findByText(/Add mediarr@example\.com to your Approved/)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Add e-reader' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add e-reader' }));
    await user.type(dialog.getByLabelText('Name'), 'Kobo');
    await user.type(dialog.getByLabelText('Email address of the e-reader'), 'a@b.com, c@d.com');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('a single address');
    await user.clear(dialog.getByLabelText('Email address of the e-reader'));
    await user.type(dialog.getByLabelText('Email address of the e-reader'), 'a@b.com');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests).toEqual([
      {
        method: 'POST',
        path: '/api/v1/books/ereaders',
        body: { name: 'Kobo', address: 'a@b.com' },
      },
    ]);
  });

  it('say when Mediarr cannot send email', async () => {
    own.sender = null;
    show(<OwnEreaders />);
    expect(await screen.findByText(/cannot send email yet/)).toBeInTheDocument();
  });

  it('are left out while books are hidden', async () => {
    hidden = ['books'];
    const fetched = vi.spyOn(globalThis, 'fetch');
    show(<OwnEreaders />);
    await waitFor(() => expect(fetched).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve));
    expect(screen.queryByRole('heading')).toBeNull();
  });
});

it('shares an e-reader with chosen users', async () => {
  shared = [
    { id: 'r1', name: 'Hall Kobo', address: 'kobo@example.com', everyone: true, userIds: [] },
  ];
  const user = show(<SharedEreaders />);
  await user.click(await screen.findByRole('button', { name: 'Edit Hall Kobo' }));
  await user.selectOptions(screen.getByLabelText('Who can use it'), 'chosen');
  await user.click(await screen.findByRole('checkbox', { name: 'Sam' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(requests).toEqual([
    {
      method: 'PUT',
      path: '/api/v1/books/shared-ereaders/r1',
      body: { name: 'Hall Kobo', address: 'kobo@example.com', everyone: false, userIds: ['u2'] },
    },
  ]);
});
