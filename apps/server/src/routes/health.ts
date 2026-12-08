import { Router } from 'express';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { MediarrDb } from '@mediarr/db';
import type { HealthResponse } from '@mediarr/shared';

export interface HealthRouteDeps {
  db: MediarrDb;
  redis: Redis;
  version: string;
  startedAt: number;
}

async function checkDatabase(db: MediarrDb): Promise<'up' | 'down'> {
  try {
    await db.execute(sql`select 1`);
    return 'up';
  } catch {
    return 'down';
  }
}

async function checkRedis(redis: Redis): Promise<'up' | 'down'> {
  try {
    const reply = await redis.ping();
    return reply === 'PONG' ? 'up' : 'down';
  } catch {
    return 'down';
  }
}

export function healthRoutes(deps: HealthRouteDeps): Router {
  const router = Router();
  router.get('/', async (_req, res) => {
    const [database, redis] = await Promise.all([checkDatabase(deps.db), checkRedis(deps.redis)]);
    const healthy = database === 'up' && redis === 'up';
    const body: HealthResponse = {
      status: healthy ? 'ok' : 'degraded',
      version: deps.version,
      uptimeSeconds: Math.round(process.uptime()),
      checks: { database, redis },
    };
    res.status(healthy ? 200 : 503).json(body);
  });
  return router;
}