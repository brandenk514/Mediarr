import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { AuthProvider, RequireAuth } from './auth';
import { api, ApiError } from './api';
import type { UserDto } from '@mediarr/shared';

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ...actual,
    api: { me: vi.fn() },
  };
});

const USER: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
};

function renderWithAuth(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter>
          <Routes>
            <Route path="/" element={ui} />
            <Route path="/login" element={<div>login route</div>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
});

describe('RequireAuth', () => {
  it('shows a loading state while the session check is in flight', () => {
    vi.mocked(api.me).mockReturnValue(new Promise(() => undefined));
    renderWithAuth(
      <RequireAuth>
        <div>protected content</div>
      </RequireAuth>,
    );
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(screen.queryByText('protected content')).not.toBeInTheDocument();
  });

  it('redirects to /login when there is no session', async () => {
    vi.mocked(api.me).mockRejectedValue(new ApiError(401, null));
    renderWithAuth(
      <RequireAuth>
        <div>protected content</div>
      </RequireAuth>,
    );
    await screen.findByText('login route');
    expect(screen.queryByText('protected content')).not.toBeInTheDocument();
  });

  it('renders children when a session exists', async () => {
    vi.mocked(api.me).mockResolvedValue({ user: USER });
    renderWithAuth(
      <RequireAuth>
        <div>protected content</div>
      </RequireAuth>,
    );
    await screen.findByText('protected content');
  });
});
