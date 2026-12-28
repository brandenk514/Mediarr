import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { HealthResponse } from '@mediarr/shared';
import { ErrorMessage } from '../../components/Message';
import { ApiError, api } from '../../lib/api';
import { formatUptime } from '../../lib/uptime';
import { RowStatus, SettingsRow, SettingsSection } from './SettingsSection';

/** Whether the API, the database and Redis are up (#587 put it on Home; the
 * redesign moved it into General, #598). */
export function SystemHealth() {
  const { t } = useTranslation();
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
        .map((key) => (key === 'database' ? t('settings.general.systemHealth.database') : t('settings.general.systemHealth.redis')))
    : [];

  function stateOf(value: 'up' | 'down' | 'unknown' | undefined): {
    tone: 'good' | 'problem' | 'muted';
    text: string;
  } {
    if (value === 'up') return { tone: 'good', text: t('settings.general.systemHealth.up') };
    if (value === 'down') return { tone: 'problem', text: t('settings.general.systemHealth.down') };
    return { tone: 'muted', text: '—' };
  }

  return (
    <SettingsSection title={t('settings.general.systemHealth.title')}>
      <SettingsRow
        title={t('settings.general.systemHealth.api')}
        status={
          <RowStatus tone={health.isLoading ? 'muted' : healthData ? 'good' : 'problem'}>
            {stateOf(health.isLoading ? 'unknown' : healthData ? 'up' : 'down').text}
          </RowStatus>
        }
      />
      <SettingsRow
        title={t('settings.general.systemHealth.database')}
        status={
          <RowStatus tone={stateOf(healthData?.checks.database).tone}>
            {stateOf(healthData?.checks.database).text}
          </RowStatus>
        }
      />
      <SettingsRow
        title={t('settings.general.systemHealth.redis')}
        status={
          <RowStatus tone={stateOf(healthData?.checks.redis).tone}>
            {stateOf(healthData?.checks.redis).text}
          </RowStatus>
        }
      />
      {downServices.length > 0 ? (
        <ErrorMessage className="text-sm">
          {t('settings.general.systemHealth.downServices', {
            services: downServices.join(t('settings.general.systemHealth.servicesSeparator')),
            count: downServices.length,
          })}
        </ErrorMessage>
      ) : health.isError ? (
        <ErrorMessage className="text-sm">
          {t('settings.general.systemHealth.unreachable')}
        </ErrorMessage>
      ) : null}
      {healthData !== undefined && (
        <p className="text-sm text-ink-muted">
          {t('settings.general.systemHealth.footer', {
            version: healthData.version,
            uptime: formatUptime(healthData.uptimeSeconds),
          })}{' '}
          {t('settings.general.systemHealth.apiAt')} <code className="font-mono">/api/v1</code>.
        </p>
      )}
    </SettingsSection>
  );
}