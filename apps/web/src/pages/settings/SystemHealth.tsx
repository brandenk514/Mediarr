import { useQuery } from '@tanstack/react-query';
import type { HealthResponse } from '@mediarr/shared';
import { ErrorMessage } from '../../components/Message';
import { ApiError, api } from '../../lib/api';
import { formatUptime } from '../../lib/uptime';

function StatusPill({ label, state }: { label: string; state: 'up' | 'down' | 'unknown' }) {
  const color =
    state === 'up'
      ? 'bg-emerald-500/15 text-emerald-400'
      : state === 'down'
        ? 'bg-red-500/15 text-red-400'
        : 'bg-zinc-700/40 text-zinc-400';
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${color}`}>
      <span className="size-1.5 rounded-full bg-current" />
      {label}: {state}
    </span>
  );
}

/** Whether the API, the database and Redis are up; on Home until #587. */
export function SystemHealth() {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const degradedHealth =
    health.error instanceof ApiError &&
    typeof health.error.body === 'object' &&
    health.error.body !== null &&
    'checks' in health.error.body
      ? (health.error.body as HealthResponse)
      : undefined;
  // A failed refetch keeps the last good response in `data`, so once the
  // check errors only the error's own payload describes the current state.
  const healthData = health.isError ? degradedHealth : health.data;
  const downServices = healthData
    ? (['database', 'redis'] as const)
        .filter((key) => healthData.checks[key] === 'down')
        .map((key) => (key === 'database' ? 'Database' : 'Redis'))
    : [];

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">System health</h2>
        {healthData && (
          <span className="text-xs text-zinc-500">
            v{healthData.version} · uptime {formatUptime(healthData.uptimeSeconds)}
          </span>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <StatusPill
          label="API"
          state={health.isLoading ? 'unknown' : healthData ? 'up' : 'down'}
        />
        <StatusPill label="Database" state={healthData?.checks.database ?? 'unknown'} />
        <StatusPill label="Redis" state={healthData?.checks.redis ?? 'unknown'} />
      </div>
      {downServices.length > 0 ? (
        <ErrorMessage className="mt-3 text-sm">
          {downServices.join(' and ')} {downServices.length === 1 ? 'is' : 'are'} down.
        </ErrorMessage>
      ) : health.isError ? (
        <ErrorMessage className="mt-3 text-sm">Could not reach the API.</ErrorMessage>
      ) : null}
    </section>
  );
}
