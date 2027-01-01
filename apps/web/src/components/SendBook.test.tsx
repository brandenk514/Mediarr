// "Send to e-reader" in a book's pop-up (#442). The real api client runs over
// a stubbed fetch, so the requests are what is checked.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { BookSendingDto } from '@mediarr/shared';
import { SendBookButton } from './SendBook';

const MB = 1024 * 1024;
const KINDLE = { id: 'r1', name: 'My Kindle', shared: false, isKindle: true };
const KOBO = { id: 'r2', name: 'Hall Kobo', shared: true, isKindle: false };
const MOBI = { id: 'e1', format: 'mobi' as const, size: 2 * MB };
const EPUB = { id: 'e2', format: 'epub' as const, size: 3 * MB };

let sending: BookSendingDto;
let posts: unknown[];
let postAnswer: () => Response;

beforeEach(() => {
  posts = [];
  sending = {
    sender: 'mediarr@example.com',
    maxAttachmentMb: 25,
    ereaders: [KINDLE, KOBO],
    editions: [MOBI, EPUB],
    sends: [],
  };
  postAnswer = () => Response.json({ id: 's1' }, { status: 202 });
  vi.stubGlobal('fetch', async (_path: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json(sending);
    posts.push(JSON.parse(init.body as string));
    return postAnswer();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderButton() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <SendBookButton bookId="b1" name="Emma" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openDialog() {
  const user = userEvent.setup();
  renderButton();
  await user.click(await screen.findByRole('button', { name: 'Send to e-reader' }));
  return { user, dialog: within(screen.getByRole('dialog', { name: 'Send “Emma”' })) };
}

it.each([
  ['email is not set up', () => (sending.sender = null)],
  ['the book has no file', () => (sending.editions = [])],
])('offers nothing when %s', async (_case, change) => {
  change();
  const fetched = vi.spyOn(globalThis, 'fetch');
  renderButton();
  await waitFor(() => expect(fetched).toHaveBeenCalled());
  await fetched.mock.results[0]!.value;
  await new Promise((resolve) => setTimeout(resolve));
  expect(screen.queryByRole('button')).toBeNull();
});

it('chooses a file that the Kindle takes, sends it and shows that it is on its way', async () => {
  const { user, dialog } = await openDialog();
  expect(dialog.getByLabelText('File')).toHaveValue('e2');
  expect(dialog.getByText(/Add mediarr@example\.com to your Approved/)).toBeInTheDocument();

  sending = {
    ...sending,
    sends: [
      {
        id: 's1',
        ereaderName: 'My Kindle',
        format: 'epub',
        status: 'sending',
        reason: null,
        createdAt: '2027-01-01T12:00:00.000Z',
      },
    ],
  };
  await user.click(dialog.getByRole('button', { name: 'Send' }));
  expect(await dialog.findByText('Sending…')).toBeInTheDocument();
  expect(posts).toEqual([{ editionId: 'e2', ereaderId: 'r1' }]);
});

it('says why a file cannot go to a Kindle, and sends it elsewhere', async () => {
  const { user, dialog } = await openDialog();
  await user.selectOptions(dialog.getByLabelText('File'), 'e1');
  expect(dialog.getByRole('alert')).toHaveTextContent('Amazon does not take MOBI files');
  await user.click(dialog.getByRole('button', { name: 'Send' }));
  expect(posts).toEqual([]);

  await user.selectOptions(dialog.getByLabelText('E-reader'), 'r2');
  expect(dialog.queryByRole('alert')).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(posts).toEqual([{ editionId: 'e1', ereaderId: 'r2' }]));
});

it('shows why sending failed', async () => {
  sending.sends = [
    {
      id: 's1',
      ereaderName: 'My Kindle',
      format: 'epub',
      status: 'failed',
      reason: 'sign_in_failed',
      createdAt: '2027-01-01T12:00:00.000Z',
    },
  ];
  postAnswer = () => Response.json({ error: 'send_limit_reached' }, { status: 429 });
  const { user, dialog } = await openDialog();
  expect(dialog.getByText(/refused the username or password/)).toBeInTheDocument();
  await user.click(dialog.getByRole('button', { name: 'Send' }));
  expect(await dialog.findByText(/sent a lot of books lately/)).toBeInTheDocument();
});

it('points to the account when there is no e-reader', async () => {
  sending.ereaders = [];
  const { dialog } = await openDialog();
  expect(dialog.getByRole('link', { name: 'Go to your account' })).toHaveAttribute(
    'href',
    '/settings/users',
  );
});
