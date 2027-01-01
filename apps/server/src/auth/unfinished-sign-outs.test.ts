/** Sign-outs that outlive a restart (issue #751), against Postgres, as in CI. */
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema, type MediarrDb } from '@mediarr/db';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { newSessionToken } from './sessions.js';
import {
  createUnfinishedSignOuts,
  MOST_SESSIONS,
  SESSION_HASH_KEY_PREFIX,
  USER_KEY_PREFIX,
  type UnfinishedSignOuts,
} from './unfinished-sign-outs.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const OTHER_SETTING = { key: 'backups.schedule', value: {} };

describe.skipIf(databaseUrl === undefined)('unfinished sign-outs', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let db: MediarrDb;
  let data: Map<string, string>;
  let redis: Redis;
  let signOuts: UnfinishedSignOuts;
  const logger = { info: vi.fn(), warn: vi.fn() };

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    db = database.db;
  }, 60_000);
  afterAll(() => database?.close());

  beforeEach(async () => {
    vi.clearAllMocks();
    await db.delete(schema.settings);
    await db.insert(schema.settings).values(OTHER_SETTING);
    data = new Map();
    redis = {
      get: async (key: string) => data.get(key) ?? null,
      set: async (key: string, value: string) => void data.set(key, value),
      del: async (key: string) => void data.delete(key),
      async *scanStream() {
        yield [...data.keys()].filter((key) => key.startsWith('session:'));
      },
    } as unknown as Redis;
    signOuts = createUnfinishedSignOuts(db, logger);
  });

  const rows = () => db.select().from(schema.settings);

  it('ends the sessions of a user after a restart, once', async () => {
    await signOuts.addUser('anna', '100');
    await signOuts.addUser('anna', '200');
    await signOuts.finish(redis);
    expect(data).toEqual(new Map([['auth-epoch:anna', '200']]));
    expect(await rows()).toMatchObject([OTHER_SETTING]);

    data.clear();
    await signOuts.finish(redis);
    expect(data.size).toBe(0);
  });

  it.each(['200', '300'])('leaves the sessions since then alone (%s)', async (current) => {
    data.set('auth-epoch:anna', current);
    await signOuts.addUser('anna', '200');
    await signOuts.finish(redis);
    expect(data.get('auth-epoch:anna')).toBe(current);
  });

  it('ends one session, without its token in the database', async () => {
    const [ended, other] = [newSessionToken(), newSessionToken()];
    data.set(`session:${ended}`, '{}').set(`session:${other}`, '{}');
    await signOuts.addSession(ended);
    await signOuts.addSession(ended);
    expect(await rows()).toHaveLength(2);
    expect(JSON.stringify(await rows())).not.toContain(ended);

    await signOuts.finish(redis);
    expect([...data.keys()]).toEqual([`session:${other}`]);
    expect(await rows()).toMatchObject([OTHER_SETTING]);
  });

  it('does not let made-up cookies fill the database', async () => {
    await signOuts.addSession('made up');
    expect(await rows()).toHaveLength(1);
    await db.insert(schema.settings).values(
      Array.from({ length: MOST_SESSIONS }, (_, index) => ({
        ...{ key: `${SESSION_HASH_KEY_PREFIX}${index}`, value: {} },
      })),
    );
    await signOuts.addSession(newSessionToken());
    expect(await rows()).toHaveLength(MOST_SESSIONS + 1);
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it('starts with a damaged row too, and ends the sessions', async () => {
    await db.insert(schema.settings).values({ key: `${USER_KEY_PREFIX}anna`, value: { epoch: 'x' } });
    await signOuts.finish(redis);
    expect(data.get('auth-epoch:anna')).toMatch(/^\d+$/);
  });
});
