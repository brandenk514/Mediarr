import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiTokensManager } from './ApiTokensManager';
import { ApiError, api } from '../../lib/api';
import { AuthProvider } from '../../lib/auth';
import type { ApiTokenDto, CreateApiTokenResponse, UserDto } from '@mediarr/shared';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      apiTokens: vi.fn(),
      createApiToken: vi.fn(),
      revokeApiToken: vi.fn(),
      users: vi.fn(),
    },
  };
});

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-18T00:00:00.000Z',
};

const VIEWER: UserDto = {
  id: 'u2',
  username: 'viewer',
  role: 'user',
  createdAt: '2026-12-18T00:00:00.000Z',
};

function tokenFixture(overrides: Partial<ApiTokenDto> = {}): ApiTokenDto {
  return {
    id: 't1',
    userId: 'u1',
    name: 'Home assistant',
    tokenPrefix: 'mdr_x7Qa1B',
    createdAt: '2026-12-20T00:00:00.000Z',
    lastUsedAt: null,
    ...overrides,
  };
}

const PLAINTEXT = 'mdr_ez8KLm2pqR4sT7vW1xY3zB6cD9fG0hJ2kL5nO8qA0cE';
const CREATED: CreateApiTokenResponse = {
  token: tokenFixture({ id: 't2', name: 'New agent' }),
  plaintext: PLAINTEXT,
};

function renderManager() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ApiTokensManager />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.apiTokens).mockReset();
  vi.mocked(api.createApiToken).mockReset();
  vi.mocked(api.revokeApiToken).mockReset();
  vi.mocked(api.users).mockReset();
  vi.mocked(api.me).mockResolvedValue({ user: ADMIN });
  vi.mocked(api.apiTokens).mockResolvedValue([]);
});

describe('ApiTokensManager (#221)', () => {
  it('lists tokens with their display prefix and usage', async () => {
    vi.mocked(api.apiTokens).mockResolvedValue([
      tokenFixture(),
      tokenFixture({
        id: 't2',
        name: 'Old script',
        tokenPrefix: 'mdr_OldScr',
        lastUsedAt: '2026-12-24T10:00:00.000Z',
      }),
    ]);
    renderManager();

    expect(await screen.findByText('Home assistant')).toBeInTheDocument();
    expect(screen.getByText('mdr_x7Qa1B…')).toBeInTheDocument();
    expect(screen.getByText('Old script')).toBeInTheDocument();
    expect(screen.getByText(/never used/)).toBeInTheDocument();
    expect(screen.getByText(/last used/)).toBeInTheDocument();
    expect(vi.mocked(api.apiTokens)).toHaveBeenCalledWith('own');
  });

  it('shows an empty state when the user has no tokens', async () => {
    renderManager();

    expect(await screen.findByText(/No tokens yet/)).toBeInTheDocument();
  });

  it('creates a token, shows the plaintext once, copies it, and dismisses', async () => {
    vi.mocked(api.createApiToken).mockResolvedValue(CREATED);
    const user = userEvent.setup();
    // user-event's setup() installs its own navigator.clipboard stub (it
    // backs user.paste with one), so jsdom's missing Clipboard API is
    // covered by spying on whatever setup() left in place — before that,
    // the property does not exist to spy on.
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    renderManager();

    await user.click(await screen.findByRole('button', { name: 'New token' }));
    await user.type(screen.getByLabelText('Name'), 'New agent');
    await user.click(screen.getByRole('button', { name: 'Create token' }));

    // React Query hands the mutation context to mutationFn as a second
    // argument, so only the first is asserted.
    expect(vi.mocked(api.createApiToken).mock.calls[0]?.[0]).toEqual({ name: 'New agent' });
    expect(await screen.findByText(PLAINTEXT)).toBeInTheDocument();
    expect(screen.getByText(/only time the full token is shown/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(PLAINTEXT);
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(PLAINTEXT)).not.toBeInTheDocument();
  });

  it('surfaces the per-user token limit when creation is refused', async () => {
    vi.mocked(api.createApiToken).mockRejectedValue(
      new ApiError(409, { error: 'token_limit_reached' }),
    );
    const user = userEvent.setup();
    renderManager();

    await user.click(await screen.findByRole('button', { name: 'New token' }));
    await user.type(screen.getByLabelText('Name'), 'One too many');
    await user.click(screen.getByRole('button', { name: 'Create token' }));

    expect(await screen.findByText(/limit of 25 tokens per user/)).toBeInTheDocument();
    // The form stays open so the user can cancel or retry.
    expect(screen.getByRole('button', { name: 'Create token' })).toBeInTheDocument();
  });

  it('clears the token-limit error once a token is revoked or the form is cancelled', async () => {
    vi.mocked(api.apiTokens).mockResolvedValue([tokenFixture()]);
    vi.mocked(api.revokeApiToken).mockResolvedValue(undefined);
    vi.mocked(api.createApiToken).mockRejectedValue(
      new ApiError(409, { error: 'token_limit_reached' }),
    );
    const user = userEvent.setup();
    renderManager();

    await user.click(await screen.findByRole('button', { name: 'New token' }));
    await user.type(screen.getByLabelText('Name'), 'One too many');
    await user.click(screen.getByRole('button', { name: 'Create token' }));
    expect(await screen.findByText(/limit of 25 tokens per user/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() =>
      expect(screen.queryByText(/limit of 25 tokens per user/)).not.toBeInTheDocument(),
    );

    await user.click(screen.getByRole('button', { name: 'Create token' }));
    expect(await screen.findByText(/limit of 25 tokens per user/)).toBeInTheDocument();
    // Cancelling with a filled name asks before discarding the form.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.queryByText(/limit of 25 tokens per user/)).not.toBeInTheDocument();
  });

  it('drops the plaintext panel when the token it shows is revoked', async () => {
    vi.mocked(api.createApiToken).mockResolvedValue(CREATED);
    vi.mocked(api.apiTokens).mockResolvedValue([CREATED.token]);
    vi.mocked(api.revokeApiToken).mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderManager();

    await user.click(await screen.findByRole('button', { name: 'New token' }));
    await user.type(screen.getByLabelText('Name'), 'New agent');
    await user.click(screen.getByRole('button', { name: 'Create token' }));
    expect(await screen.findByText(PLAINTEXT)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(screen.queryByText(PLAINTEXT)).not.toBeInTheDocument());
  });

  it('does not show the previous user’s cached tokens after a user switch', async () => {
    vi.mocked(api.apiTokens).mockResolvedValueOnce([tokenFixture()]);
    const queryClient = renderManager();
    expect(await screen.findByText('Home assistant')).toBeInTheDocument();

    // The next user's own listing is still loading.
    vi.mocked(api.apiTokens).mockReturnValue(new Promise(() => {}));
    act(() => {
      queryClient.setQueryData(['me'], { user: VIEWER });
    });
    await waitFor(() => expect(screen.queryByText('Home assistant')).not.toBeInTheDocument());
  });

  it('revokes a token through the confirmation dialog', async () => {
    vi.mocked(api.apiTokens).mockResolvedValue([tokenFixture()]);
    vi.mocked(api.revokeApiToken).mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderManager();

    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Home assistant');
    expect(dialog).toHaveTextContent(/lose access immediately/);
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));

    await waitFor(() =>
      expect(vi.mocked(api.revokeApiToken).mock.calls[0]?.[0]).toBe('t1'),
    );
  });

  it('lets admins list every user’s tokens with usernames', async () => {
    vi.mocked(api.users).mockResolvedValue([ADMIN, VIEWER]);
    vi.mocked(api.apiTokens)
      .mockResolvedValueOnce([])
      .mockResolvedValue([tokenFixture({ userId: 'u2', name: 'Viewer token' })]);
    const user = userEvent.setup();
    renderManager();

    // The scope toggle appears with the session, which loads async.
    await user.click(await screen.findByRole('button', { name: 'All users' }));

    expect(await screen.findByText('Viewer token')).toBeInTheDocument();
    // The username mapping lands with the admin-only users query, which
    // resolves after the token row itself.
    expect(await screen.findByText('viewer')).toBeInTheDocument();
    expect(vi.mocked(api.apiTokens)).toHaveBeenLastCalledWith('all');
  });

  it('hides the all-users listing from non-admins', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: VIEWER });
    renderManager();

    expect(await screen.findByRole('button', { name: 'New token' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'All users' })).not.toBeInTheDocument();
    // The listing waits for the session.
    await waitFor(() => expect(vi.mocked(api.apiTokens)).toHaveBeenCalledWith('own'));
    expect(vi.mocked(api.users)).not.toHaveBeenCalled();
  });

  it('shows a load error when the listing fails', async () => {
    vi.mocked(api.apiTokens).mockRejectedValue(new ApiError(500, null));
    renderManager();

    expect(await screen.findByText('Request failed (HTTP 500).')).toBeInTheDocument();
  });

  // #598 review: the button stays mounted (hidden) while the dialog is up,
  // so the dialog can hand the focus back to it on close.
  it('keeps the New token button mounted, hidden while the dialog is up', async () => {
    const user = userEvent.setup();
    renderManager();

    const newToken = await screen.findByRole('button', { name: 'New token' });
    await user.click(newToken);
    // In the DOM but out of the accessibility tree: it must not stand as a
    // second control while the dialog owns the screen.
    expect(newToken).toHaveAttribute('hidden');
    expect(screen.queryByRole('button', { name: 'New token' })).not.toBeInTheDocument();

    // A typed name makes the close ask; discarding returns the focus to it.
    await user.type(screen.getByLabelText('Name'), 'Agent');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(newToken).toBeVisible();
    await waitFor(() => expect(newToken).toHaveFocus());
  });
});