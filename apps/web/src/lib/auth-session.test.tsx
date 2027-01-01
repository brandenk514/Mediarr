// Session expiry end to end in the browser: the real api client and
// AuthProvider over a stubbed fetch, unlike auth.test.tsx, which mocks api.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { UserDto } from '@mediarr/shared';
import { AccountSection } from '../pages/settings/AccountSection';
import { AuthProvider, RequireAuth, useAuth } from './auth';
import { api } from './api';

const USER: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
};

const ME = '/api/v1/auth/me';
const NO_SESSION = () => Response.json({ error: 'unauthenticated' }, { status: 401 });
const SIGNED_IN = () => Response.json({ user: USER });

let routes: Record<string, () => Response | Promise<Response>>;
let calls: string[];

beforeEach(() => {
  calls = [];
  routes = { [ME]: SIGNED_IN };
  vi.stubGlobal('fetch', async (path: string) => {
    calls.push(path);
    const respond = routes[path];
    if (!respond) throw new Error(`no stubbed response for ${path}`);
    return respond();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function renderSignedIn(ui: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter>
          <Routes>
            <Route
              path="/"
              element={
                <RequireAuth>
                  <div>protected content</div>
                  {ui}
                </RequireAuth>
              }
            />
            <Route path="/login" element={<div>login route</div>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  await screen.findByText('protected content');
}

const meCalls = () => calls.filter((path) => path === ME).length;

describe('expired sessions', () => {
  it('returns to the login page once the server confirms the session is gone', async () => {
    await renderSignedIn(null);
    routes[ME] = NO_SESSION;
    routes['/api/v1/modules'] = NO_SESSION;

    await expect(api.modules()).rejects.toMatchObject({ status: 401 });

    expect(await screen.findByText('login route')).toBeInTheDocument();
    expect(screen.queryByText('protected content')).not.toBeInTheDocument();
  });

  it('keeps the user signed in when the session turns out to be live', async () => {
    await renderSignedIn(null);
    routes['/api/v1/modules'] = NO_SESSION;

    await expect(api.modules()).rejects.toMatchObject({ status: 401 });

    await waitFor(() => expect(meCalls()).toBe(2));
    // Let the check's answer reach the page before looking at it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('protected content')).toBeInTheDocument();
  });

  it('keeps the user signed in when the check cannot reach the server', async () => {
    await renderSignedIn(null);
    routes['/api/v1/modules'] = NO_SESSION;
    routes[ME] = () => Promise.reject(new TypeError('network down'));

    await expect(api.modules()).rejects.toMatchObject({ status: 401 });

    await waitFor(() => expect(meCalls()).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('protected content')).toBeInTheDocument();
  });

  it('checks the session once for a burst of refused calls', async () => {
    await renderSignedIn(null);
    routes[ME] = NO_SESSION;
    routes['/api/v1/modules'] = NO_SESSION;

    await Promise.allSettled([api.modules(), api.modules(), api.modules()]);

    await screen.findByText('login route');
    expect(meCalls()).toBe(2);
  });
});

describe('opening the app while the server cannot tell who is signed in', () => {
  afterEach(() => void vi.useRealTimers());

  it('asks again instead of showing the sign-in page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes[ME] = () => Response.json({ error: 'redis_unavailable' }, { status: 503 });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <MemoryRouter>
            <Routes>
              <Route path="/" element={<RequireAuth>protected content</RequireAuth>} />
              <Route path="/login" element={<div>login route</div>} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('isn’t ready');

    await vi.advanceTimersByTimeAsync(5_000);
    expect(meCalls()).toBe(2);
    expect(screen.getByRole('alert')).toBeInTheDocument();

    routes[ME] = SIGNED_IN;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await screen.findByText('protected content')).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(meCalls()).toBe(3);
  });
});

describe('signing in while the server is asked who is signed in', () => {
  it('does not take the answer from before for the new session', async () => {
    // The first check fails, and the next one is still on its way after signing in.
    routes[ME] = () => Response.json({ error: 'redis_unavailable' }, { status: 503 });
    routes['/api/v1/auth/login'] = SIGNED_IN;
    const queryClient = new QueryClient();
    let result: Promise<void> | undefined;
    function Session() {
      const { user, login, isUnreachable } = useAuth();
      if (user) return <p>in as {user.username}</p>;
      return (
        <button onClick={() => (result = login('admin', 'x'))}>
          {isUnreachable ? 'sign in later' : 'sign in'}
        </button>
      );
    }
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <Session />
        </AuthProvider>
      </QueryClientProvider>,
    );
    const button = await screen.findByRole('button', { name: 'sign in later' });
    let answer = (_: Response) => {};
    routes[ME] = () => new Promise<Response>((resolve) => (answer = resolve));
    void queryClient.refetchQueries({ queryKey: ['me'] });
    await waitFor(() => expect(meCalls()).toBe(2));

    const before = answer;
    routes[ME] = SIGNED_IN;
    await userEvent.click(button);
    await waitFor(() => expect(calls).toContain('/api/v1/auth/login'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    before(NO_SESSION());

    await expect(result).resolves.toBeUndefined();
    expect(await screen.findByText('in as admin')).toBeInTheDocument();
  });
});

describe('another user on the same browser', () => {
  function Watched() {
    const query = useQuery({
      queryKey: ['home'],
      queryFn: async () => (await fetch('/home')).text(),
    });
    return <p>{query.data ?? 'loading'}</p>;
  }

  it('never sees what was loaded for the one before', async () => {
    routes['/home'] = () => new Response('watched by admin');
    await renderSignedIn(<Watched />);
    await screen.findByText('watched by admin');

    let answer = (_: Response) => {};
    routes['/home'] = () => new Promise<Response>((resolve) => (answer = resolve));
    routes[ME] = () => Response.json({ user: { ...USER, id: 'u2', username: 'ben' } });
    routes['/api/v1/modules'] = NO_SESSION;
    await expect(api.modules()).rejects.toMatchObject({ status: 401 });

    expect(await screen.findByText('loading')).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((path) => path === '/home')).toHaveLength(2));
    answer(new Response('watched by ben'));
    expect(await screen.findByText('watched by ben')).toBeInTheDocument();
  });

  it('starts without it after signing out', async () => {
    routes['/home'] = () => new Response('watched by admin');
    routes['/api/v1/auth/logout'] = () => new Response(null, { status: 204 });
    routes['/api/v1/auth/login'] = SIGNED_IN;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Session() {
      const { user, login, logout } = useAuth();
      return user ? (
        <>
          <Watched />
          <button onClick={() => void logout()}>out</button>
        </>
      ) : (
        <button onClick={() => void login('ben', 'x')}>in</button>
      );
    }
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <Session />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('watched by admin');
    await userEvent.click(screen.getByRole('button', { name: 'out' }));
    const signIn = await screen.findByRole('button', { name: 'in' });
    routes['/home'] = () => new Promise<Response>(() => {});
    await userEvent.click(signIn);
    expect(await screen.findByText('loading')).toBeInTheDocument();
    expect(screen.queryByText('watched by admin')).toBeNull();
  });
});

describe('changing the password', () => {
  it('reports a wrong current password without signing the user out', async () => {
    routes['/api/v1/auth/password'] = () =>
      Response.json({ error: 'invalid_credentials' }, { status: 401 });
    await renderSignedIn(<AccountSection user={USER} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Change your password' }));

    await user.type(screen.getByLabelText('Current password'), 'not-my-password');
    await user.type(screen.getByLabelText('New password'), 'hunter3-long');
    await user.type(screen.getByLabelText('Confirm new password'), 'hunter3-long');
    await user.click(dialog.getByRole('button', { name: 'Change password' }));

    expect(await screen.findByText('Your current password is incorrect.')).toBeInTheDocument();
    expect(screen.getByText('protected content')).toBeInTheDocument();
    expect(meCalls()).toBe(1);
  });
});
