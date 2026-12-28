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

/** The row's state word, read from the hairline row that carries its name. */
function statusOf(name: string): string {
  const row = screen.getByText(name).closest('.border-t');
  expect(row).not.toBeNull();
  return row!.textContent ?? '';
}

describe('System health', () => {
  it('maps health checks to row statuses', async () => {
    vi.mocked(api.health).mockResolvedValue(HEALTH);
    renderHealth();

    // The footer only renders once the check settles, so awaiting it also
    // waits for the row statuses below to be final.
    expect(await screen.findByText(/Version 0\.1\.0, up <1m\./)).toBeInTheDocument();
    expect(statusOf('API')).toContain('Up');
    expect(statusOf('Database')).toContain('Up');
    expect(statusOf('Redis')).toContain('Down');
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

    // The error message only renders once the failed check settles, so
    // awaiting it also waits for the row statuses below to be final.
    expect(await screen.findByText('Database is down.')).toBeInTheDocument();
    expect(screen.getByText('API')).toBeInTheDocument();
    expect(statusOf('API')).toContain('Up');
    expect(statusOf('Database')).toContain('Down');
    expect(statusOf('Redis')).toContain('Up');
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
    expect(screen.getByText('API')).toBeInTheDocument();
    expect(statusOf('API')).toContain('Up');
    expect(statusOf('Database')).toContain('Down');
    expect(screen.queryByText('Could not reach the API.')).not.toBeInTheDocument();
  });

  it('drops a cached healthy response once the API is unreachable', async () => {
    vi.mocked(api.health).mockRejectedValue(new Error('network down'));
    renderHealth({ ...HEALTH, checks: { database: 'up', redis: 'up' } });

    expect(await screen.findByText('Could not reach the API.')).toBeInTheDocument();
    expect(statusOf('API')).toContain('Down');
    expect(statusOf('Database')).toContain('—');
    expect(statusOf('Redis')).toContain('—');
  });
});
