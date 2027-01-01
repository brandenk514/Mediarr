import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, type Path } from 'react-router-dom';
import { api, ApiError, onUnauthorized } from './api';
import type { UserDto } from '@mediarr/shared';
import { ErrorState, LoadingState } from '../components/states';

interface AuthContextValue {
  user: UserDto | null;
  isLoading: boolean;
  /** The server could not say whether there is a session; it is asked again. */
  isUnreachable: boolean;
  /** The user left on purpose, so the next sign-in starts at Home. */
  hasSignedOut: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

/**
 * The password was right, but the browser did not send the session back: it
 * drops the cookie when the connection is not encrypted.
 */
export class SessionNotKeptError extends Error {
  constructor() {
    super('The browser did not keep the session');
    this.name = 'SessionNotKeptError';
  }
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** How soon to ask again while the server can't say who is signed in. */
const RETRY_MS = 5_000;

/** The signed-in user, or null when the server says there is no session. */
async function fetchSession(): Promise<{ user: UserDto } | null> {
  try {
    return await api.me();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [hasSignedOut, setHasSignedOut] = useState(false);
  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: fetchSession,
    retry: false,
    refetchInterval: ({ state }) =>
      state.data === undefined && state.errorUpdateCount > 0 ? RETRY_MS : false,
  });
  // A query without data is loading again during each retry.
  const isUnreachable = meQuery.data === undefined && meQuery.isFetched;

  // One refused call does not prove the session is gone: it may have been sent
  // under an earlier session, or landed while a password change re-stamped this
  // one. Ask the server; concurrent refusals share a single check.
  useEffect(
    () =>
      onUnauthorized(() => {
        void queryClient.invalidateQueries({ queryKey: ['me'] }, { cancelRefetch: false });
      }),
    [queryClient],
  );

  const user = meQuery.data?.user ?? null;

  // What was loaded for one user, such as what they watched, must not show up
  // for the next one. By now the pages of someone who signed out are gone;
  // those of a user who took over the session in another tab load again.
  const userId = user?.id;
  const lastUserId = useRef(userId);
  useEffect(() => {
    const before = lastUserId.current;
    lastUserId.current = userId;
    if (before === undefined || before === userId) return;
    void queryClient.resetQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'me' });
  }, [userId, queryClient]);

  async function login(username: string, password: string): Promise<void> {
    await api.login({ username, password });
    // A check that is still under way was sent without the new session.
    await queryClient.cancelQueries({ queryKey: ['me'] });
    await queryClient.invalidateQueries({ queryKey: ['me'] });
    // invalidateQueries does not report how the check went.
    const session = queryClient.getQueryState(['me']);
    if (session?.error) throw session.error;
    if (!session?.data) throw new SessionNotKeptError();
    setHasSignedOut(false);
  }

  async function logout(): Promise<void> {
    await api.logout();
    setHasSignedOut(true);
    queryClient.setQueryData(['me'], null);
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading: meQuery.isLoading && !isUnreachable,
        isUnreachable,
        hasSignedOut,
        login,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** What the sign-in page is told about where to go next. */
export interface SignInState {
  from?: Path;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { user, isLoading, isUnreachable, hasSignedOut } = useAuth();
  const { pathname, search, hash } = useLocation();
  if (isUnreachable) {
    return (
      <div className="grid min-h-screen place-items-center px-4">
        <ErrorState>{t('errors.serverUnreachable')}</ErrorState>
      </div>
    );
  }
  if (isLoading) {
    return (
      <div className="grid min-h-screen place-items-center">
        <LoadingState>Loading…</LoadingState>
      </div>
    );
  }
  if (!user) {
    const state: SignInState = hasSignedOut ? {} : { from: { pathname, search, hash } };
    return <Navigate to="/login" replace state={state} />;
  }
  return <>{children}</>;
}
