import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { UserDto } from '@mediarr/shared';
import SignIn, { signInErrorMessage } from './SignIn';
import { api, ApiError } from '../lib/api';
import { AuthProvider, RequireAuth, useAuth } from '../lib/auth';
import i18n from '../lib/i18n';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { me: vi.fn(), login: vi.fn(), logout: vi.fn() },
  };
});

const USER: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
};

/** Any page behind the sign-in: shows its own address. */
function ProtectedPage() {
  const { pathname, search, hash } = useLocation();
  const { logout } = useAuth();
  return (
    <>
      <div>{`at ${pathname}${search}${hash}`}</div>
      <button onClick={() => void logout()}>Sign out</button>
    </>
  );
}

function renderAt(route: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route path="/login" element={<SignIn />} />
            <Route
              path="*"
              element={
                <RequireAuth>
                  <ProtectedPage />
                </RequireAuth>
              }
            />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

async function signIn() {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Username'), 'admin');
  await user.type(screen.getByLabelText('Password'), 'hunter2-long');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  return user;
}

/** The server accepts the password, and the browser keeps the session. */
function acceptSignIn() {
  vi.mocked(api.login).mockImplementation(async () => {
    vi.mocked(api.me).mockResolvedValue({ user: USER });
    return { user: USER };
  });
}

beforeEach(() => {
  vi.mocked(api.me).mockReset().mockRejectedValue(new ApiError(401, null));
  vi.mocked(api.login).mockReset();
  vi.mocked(api.logout).mockReset().mockResolvedValue(undefined);
});

describe('SignIn form', () => {
  it('names its fields for password managers', () => {
    renderAt('/login');
    const username = screen.getByLabelText('Username');
    const password = screen.getByLabelText('Password');
    expect(username).toHaveAttribute('autocomplete', 'username');
    expect(username).toHaveAttribute('name', 'username');
    expect(password).toHaveAttribute('autocomplete', 'current-password');
    expect(password).toHaveAttribute('type', 'password');
    expect(username.closest('form')).toBe(password.closest('form'));
  });

  it('announces a failed try and keeps the username', async () => {
    vi.mocked(api.login).mockRejectedValue(new ApiError(401, null));
    renderAt('/login');
    await signIn();

    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong username or password.');
    expect(screen.getByLabelText('Username')).toHaveValue('admin');
    expect(screen.getByRole('button', { name: 'Sign in' })).toHaveFocus();
  });

  it('says how long sign-in is paused', async () => {
    vi.mocked(api.login).mockRejectedValue(new ApiError(429, { error: 'rate_limited' }, 900));
    renderAt('/login');
    await signIn();

    expect(await screen.findByRole('alert')).toHaveTextContent('Try again in 15 minutes.');
  });

  it('says so when the browser did not keep the session', async () => {
    vi.mocked(api.login).mockResolvedValue({ user: USER });
    renderAt('/login');
    await signIn();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'your browser didn’t keep you signed in',
    );
  });

  it('reports a session check that fails after the password was accepted', async () => {
    vi.mocked(api.login).mockImplementation(async () => {
      vi.mocked(api.me).mockRejectedValue(new ApiError(502, null));
      return { user: USER };
    });
    renderAt('/login');
    await signIn();

    expect(await screen.findByRole('alert')).toHaveTextContent('Is the server reachable?');
  });

  it('sends one try at a time', async () => {
    vi.mocked(api.login).mockReturnValue(new Promise(() => undefined));
    renderAt('/login');
    const user = await signIn();

    await user.click(screen.getByRole('button', { name: 'Signing in…' }));
    await user.type(screen.getByLabelText('Password'), '{Enter}');

    expect(api.login).toHaveBeenCalledTimes(1);
    expect(api.login).toHaveBeenCalledWith({ username: 'admin', password: 'hunter2-long' });
  });
});

describe('after signing in', () => {
  it('opens the page the user asked for', async () => {
    acceptSignIn();
    renderAt('/movies?q=dune&page=2#top');
    await signIn();

    expect(await screen.findByText('at /movies?q=dune&page=2#top')).toBeInTheDocument();
  });

  it('opens Home when no page was asked for', async () => {
    acceptSignIn();
    renderAt('/login');
    await signIn();

    expect(await screen.findByText('at /')).toBeInTheDocument();
  });

  it('opens Home after signing out, not the page left behind', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: USER });
    renderAt('/settings/users');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    acceptSignIn();
    await signIn();

    await waitFor(() => expect(screen.getByText('at /')).toBeInTheDocument());
  });
});

describe('the warning about the connection', () => {
  it.each([
    ['http:', 'nas.local', true],
    ['https:', 'nas.local', false],
    ['http:', 'localhost', false],
  ])('%s//%s: %s', (protocol, hostname, shown) => {
    vi.stubGlobal('location', { protocol, hostname });
    try {
      renderAt('/login');
      expect(screen.queryAllByText(/This connection isn’t encrypted/)).toHaveLength(shown ? 1 : 0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('signInErrorMessage (#296)', () => {
  it('includes the wait on 429 when Retry-After is known', () => {
    expect(signInErrorMessage(i18n.t, new ApiError(429, null, 45))).toContain('Try again in 45 seconds.');
    expect(signInErrorMessage(i18n.t, new ApiError(429, null, 120))).toContain('Try again in 2 minutes.');
    expect(signInErrorMessage(i18n.t, new ApiError(429, null, 1))).toContain('in 1 second.');
    expect(signInErrorMessage(i18n.t, new ApiError(429, null, 60))).toContain('in 1 minute.');
    expect(signInErrorMessage(i18n.t, new ApiError(429, null))).toContain('Wait a while');
  });

  it('keeps the reachability hint for network or unexpected failures', () => {
    const hint = 'Sign-in failed. Is the server reachable?';
    expect(signInErrorMessage(i18n.t, new Error('network'))).toBe(hint);
    expect(signInErrorMessage(i18n.t, new ApiError(500, null))).toBe(hint);
  });
});
