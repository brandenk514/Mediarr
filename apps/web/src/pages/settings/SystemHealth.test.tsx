import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SystemHealth } from './SystemHealth';
import { ApiError, api } from '../../lib/api';
import type { HealthResponse } from '@mediarr/shared';

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    api: { health: vi.fn() },
  };
});

const HEALTH: HealthResponse = {
  status: 'ok',
  version: '0.1.0',
  uptimeSeconds: 42,
  checks: { database: 'up', redis: 'down' },
};

function renderHealth(cachedHealth?: HealthResponse) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (cachedHealth !== undefined) {
    queryClient.setQueryData(['health'], cachedHealth);
  }
  return render(
    <QueryClientProvider client={queryClient}>
      <SystemHealth />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.health).mockReset();
});

describe('System health', () => {
  it('maps health checks to status pills', async () => {
    vi.mocked(api.health).mockResolvedValue(HEALTH);
    renderHealth();

    expect(await screen.findByText('API: up')).toBeInTheDocument();
    expect(screen.getByText('Database: up')).toBeInTheDocument();
    expect(screen.getByText('Redis: down')).toBeInTheDocument();
    expect(screen.getByText('v0.1.0 · uptime <1m')).toBeInTheDocument();
  });

  it('shows a reachability error when the health check fails', async () => {
    vi.mocked(api.health).mockRejectedValue(new Error('network down'));
    renderHealth();

    expect(await screen.findByText('Could not reach the API.')).toBeInTheDocument();
  });

  it('names the down service when health returns a degraded 503 payload', async () => {
    vi.mocked(api.health).mockRejectedValue(
      new ApiError(503, {
        status: 'degraded',
        version: '0.1.0',
        uptimeSeconds: 42,
        checks: { database: 'down', redis: 'up' },
      }),
    );
    renderHealth();

    expect(await screen.findByText('API: up')).toBeInTheDocument();
    expect(screen.getByText('Database: down')).toBeInTheDocument();
    expect(screen.getByText('Redis: up')).toBeInTheDocument();
    expect(screen.getByText('Database is down.')).toBeInTheDocument();
  });

  it('names the down service when an earlier healthy response is still cached', async () => {
    vi.mocked(api.health).mockRejectedValue(
      new ApiError(503, {
        status: 'degraded',
        version: '0.1.0',
        uptimeSeconds: 42,
        checks: { database: 'down', redis: 'up' },
      }),
    );
    renderHealth({ ...HEALTH, checks: { database: 'up', redis: 'up' } });

    expect(await screen.findByText('Database is down.')).toBeInTheDocument();
    expect(screen.getByText('API: up')).toBeInTheDocument();
    expect(screen.getByText('Database: down')).toBeInTheDocument();
    expect(screen.queryByText('Could not reach the API.')).not.toBeInTheDocument();
  });

  it('drops a cached healthy response once the API is unreachable', async () => {
    vi.mocked(api.health).mockRejectedValue(new Error('network down'));
    renderHealth({ ...HEALTH, checks: { database: 'up', redis: 'up' } });

    expect(await screen.findByText('Could not reach the API.')).toBeInTheDocument();
    expect(screen.getByText('API: down')).toBeInTheDocument();
    expect(screen.getByText('Database: unknown')).toBeInTheDocument();
    expect(screen.getByText('Redis: unknown')).toBeInTheDocument();
  });
});
