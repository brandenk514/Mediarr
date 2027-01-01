import { createHash } from 'node:crypto';
import { count, inArray, like } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { schema, type MediarrDb } from '@mediarr/db';
import type { Logger } from '../lib/logger.js';
import {
  bumpAuthEpoch,
  createRedisSessionStore,
  isSessionToken,
  readAuthEpoch,
  SESSION_KEY_PREFIX,
} from './sessions.js';

/**
 * Sign-outs that Redis did not answer in time (issue #751). The commands still
 * wait in this process, but a restart before Redis is back would lose them, and
 * the sessions would go on. So they are noted in the database as well, in the
 * generic settings table, and the next start makes up for what was lost.
 */
export const USER_KEY_PREFIX = 'unfinished-sign-out.user.';
export const SESSION_HASH_KEY_PREFIX = 'unfinished-sign-out.session.';

/** Anybody can sign out with a made-up cookie, which must not fill the database. */
export const MOST_SESSIONS = 1_000;

const USER_VALUE = z.object({ epoch: z.string().regex(/^\d+$/) });

export interface UnfinishedSignOuts {
  /** Every session of a user from before `epoch` is to end. */
  addUser(userId: string, epoch: string): Promise<void>;
  /** One session is to end. */
  addSession(token: string): Promise<void>;
  /** Ends what is still there. Must be done before the first request is answered. */
  finish(redis: Redis): Promise<void>;
}

/** A token is as good as a password, so the database gets only its hash. */
function hashOf(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function createUnfinishedSignOuts(
  db: MediarrDb,
  logger: Pick<Logger, 'info' | 'warn'>,
): UnfinishedSignOuts {
  const { settings } = schema;

  async function add(key: string, value: object): Promise<void> {
    await db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
  }

  async function endSessions(redis: Redis, hashes: ReadonlySet<string>): Promise<void> {
    if (hashes.size === 0) return;
    for await (const keys of redis.scanStream({ match: `${SESSION_KEY_PREFIX}*`, count: 1000 })) {
      for (const key of keys as string[]) {
        if (hashes.has(hashOf(key.slice(SESSION_KEY_PREFIX.length)))) await redis.del(key);
      }
    }
  }

  return {
    addUser: (userId, epoch) => add(`${USER_KEY_PREFIX}${userId}`, { epoch }),

    async addSession(token) {
      if (!isSessionToken(token)) return;
      const [row] = await db
        .select({ rows: count() })
        .from(settings)
        .where(like(settings.key, `${SESSION_HASH_KEY_PREFIX}%`));
      if ((row?.rows ?? 0) >= MOST_SESSIONS) {
        logger.warn('Too many unfinished sign-outs: a restart before Redis is back loses this one');
        return;
      }
      await add(`${SESSION_HASH_KEY_PREFIX}${hashOf(token)}`, {});
    },

    async finish(redis) {
      const store = createRedisSessionStore(redis);
      const rows = await db
        .select({ key: settings.key, value: settings.value })
        .from(settings)
        .where(like(settings.key, 'unfinished-sign-out.%'));
      if (rows.length === 0) return;
      const hashes = new Set<string>();
      for (const { key, value } of rows) {
        if (key.startsWith(SESSION_HASH_KEY_PREFIX)) {
          hashes.add(key.slice(SESSION_HASH_KEY_PREFIX.length));
          continue;
        }
        // Only this writes the rows. One that is damaged must not keep the server
        // from starting, and ends the sessions all the same.
        const { epoch } = USER_VALUE.safeParse(value).data ?? { epoch: String(Date.now()) };
        const userId = key.slice(USER_KEY_PREFIX.length);
        // Usually the command did arrive, or a later change came after it. Going
        // back would end the sessions since then.
        if (Number(await readAuthEpoch(store, userId)) < Number(epoch)) {
          await bumpAuthEpoch(store, userId, epoch);
        }
      }
      await endSessions(redis, hashes);
      await db.delete(settings).where(inArray(settings.key, rows.map(({ key }) => key)));
      logger.info({ signOuts: rows.length }, 'Finished the sign-outs from before the restart');
    },
  };
}
