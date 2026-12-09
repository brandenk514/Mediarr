import type { Logger } from '../lib/logger.js';
import { MediaServerError, type MediaServerService } from '../media-servers/service.js';

/** How often the background sweep re-checks every configured media server. */
export const MEDIA_SERVER_HEALTH_INTERVAL_MS = 5 * 60 * 1000;

export interface HealthSweepResult {
  checked: number;
  unhealthy: number;
  /** Servers whose check threw (missing credential, tampered data, ...). */
  errors: number;
}

/**
 * Probes every configured media server; service.test() persists each outcome
 * so the sweep and the UI share one source of truth. One bad server never
 * aborts the sweep. Logs carry only ids and static codes — probe errors are
 * mapped inside the service and never echo URLs or configuration values.
 */
export async function runMediaServerHealthCheck(
  service: Pick<MediaServerService, 'list' | 'test'>,
  logger: Pick<Logger, 'warn'>,
): Promise<HealthSweepResult> {
  const servers = await service.list();
  const result: HealthSweepResult = { checked: 0, unhealthy: 0, errors: 0 };
  for (const server of servers) {
    try {
      const outcome = await service.test(server.id);
      result.checked += 1;
      if (!outcome.ok) {
        result.unhealthy += 1;
      }
    } catch (error) {
      result.errors += 1;
      logger.warn(
        {
          serverId: server.id,
          code: error instanceof MediaServerError ? error.code : 'internal_error',
        },
        'Media server health check failed',
      );
    }
  }
  return result;
}