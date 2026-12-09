import { describe, expect, it, vi } from 'vitest';
import {
  MEDIA_SERVER_HEALTH_INTERVAL_MS,
  runMediaServerHealthCheck,
} from './media-server-health.js';
import { MediaServerError, type MediaServerService } from '../media-servers/service.js';

interface FakeServiceOptions {
  servers?: Array<{ id: string; name: string }>;
  outcomes?: Record<string, { ok: boolean; error?: Error }>;
}

function fakeService(options: FakeServiceOptions): MediaServerService {
  const servers = options.servers ?? [];
  return {
    async list() {
      return servers.map((server) => ({
        id: server.id,
        name: server.name,
        type: 'plex' as const,
        url: 'http://example.invalid',
        createdAt: '2026-12-08T00:00:00.000Z',
        health: null,
      }));
    },
    async test(id: string) {
      const outcome = options.outcomes?.[id]; // eslint-disable-line security/detect-object-injection -- fixed test fixture record indexed by server id
      if (outcome?.error) {
        throw outcome.error;
      }
      return { ok: outcome?.ok ?? true };
    },
    // The sweep only uses list + test; the rest would be a bug to call.
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    testRequest: vi.fn(),
  } as unknown as MediaServerService;
}

const logger = { warn: vi.fn() };

describe('runMediaServerHealthCheck', () => {
  it('sweeps every server and counts outcomes', async () => {
    const service = fakeService({
      servers: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
        { id: 'c', name: 'C' },
      ],
      outcomes: { b: { ok: false } },
    });
    const result = await runMediaServerHealthCheck(service, logger);
    expect(result).toEqual({ checked: 3, unhealthy: 1, errors: 0 });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('isolates a throwing server and logs a static code', async () => {
    const service = fakeService({
      servers: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
      ],
      outcomes: { b: { ok: false, error: new MediaServerError(503, 'credential_key_required') } },
    });
    const result = await runMediaServerHealthCheck(service, logger);
    expect(result).toEqual({ checked: 1, unhealthy: 0, errors: 1 });
    expect(logger.warn).toHaveBeenCalledWith(
      { serverId: 'b', code: 'credential_key_required' },
      'Media server health check failed',
    );
  });

  it('labels non-MediaServerError throws as internal_error', async () => {
    const service = fakeService({
      servers: [{ id: 'a', name: 'A' }],
      outcomes: { a: { ok: false, error: new Error('decrypt exploded') } },
    });
    const result = await runMediaServerHealthCheck(service, logger);
    expect(result.errors).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      { serverId: 'a', code: 'internal_error' },
      'Media server health check failed',
    );
  });

  it('handles an empty server list', async () => {
    const result = await runMediaServerHealthCheck(fakeService({}), logger);
    expect(result).toEqual({ checked: 0, unhealthy: 0, errors: 0 });
  });

  it('schedules every five minutes', () => {
    expect(MEDIA_SERVER_HEALTH_INTERVAL_MS).toBe(5 * 60 * 1000);
  });
});