import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { BackupDto } from '@mediarr/shared';
import { encryptSecret } from '../lib/crypto.js';
import type { ToolSpawn } from './service.js';
import {
  RestoreError,
  runRestore,
  type RestoreDeps,
  type RestoreRedis,
} from './restore.js';

const DIRS: string[] = [];

async function backupDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mediarr-restore-'));
  DIRS.push(dir);
  return dir;
}

afterAll(async () => {
  await Promise.all(DIRS.map((dir) => rm(dir, { recursive: true, force: true })));
});

const NAME = 'backup-20261226T163000Z.dump';
const DUMP_BYTES = Buffer.from('custom-format-dump');
const DATABASE_URL = 'postgres://mediarr:s3cret-pw@db:5432/mediarr';
const PASSWORD = 's3cret-pw';
const KEY = 'a'.repeat(64);
const OTHER_KEY = 'b'.repeat(64);
const CURRENT_SCHEMA = 36;

interface SpawnCall {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * A pg_restore stand-in: --list parses whatever was written unless told
 * otherwise, and the restore run itself answers with the configured code.
 */
function fakeSpawn(
  overrides: {
    listCode?: number;
    restoreCode?: number;
    neverStarts?: boolean;
    restoreStderr?: string;
  } = {},
): { spawn: ToolSpawn; calls: SpawnCall[] } {
  const calls: SpawnCall[] = [];
  const spawn: ToolSpawn = async (command, args, env) => {
    calls.push({ command, args, env });
    if (overrides.neverStarts) {
      return { code: null, stdout: '', stderr: 'spawn failed' };
    }
    if (args[0] === '--list') {
      return { code: overrides.listCode ?? 0, stdout: 'table of contents', stderr: '' };
    }
    return { code: overrides.restoreCode ?? 0, stdout: '', stderr: overrides.restoreStderr ?? '' };
  };
  return { spawn, calls };
}

function fakeRedis(overrides: { sessionKeys?: string[]; flushFails?: boolean } = {}): {
  ops: RestoreRedis;
  state: { removed: string[]; obliterated: boolean; patterns: string[] };
} {
  const state = { removed: [] as string[], obliterated: false, patterns: [] as string[] };
  const ops: RestoreRedis = {
    async listKeys(pattern) {
      state.patterns.push(pattern);
      if (overrides.flushFails) {
        throw new Error('redis is down');
      }
      return pattern === 'session:*' ? (overrides.sessionKeys ?? []) : [];
    },
    async removeKeys(keys) {
      state.removed.push(...keys);
    },
    async clearQueue() {
      state.obliterated = true;
    },
  };
  return { ops, state };
}

function fakeQuery(
  overrides: {
    connected?: number;
    tables?: number;
    migrations?: number | 'throw';
    /** Encrypted values per table, like the real queries return them. */
    secretsByTable?: Partial<Record<'media_servers' | 'indexers' | 'download_clients', string[]>>;
    secretsThrowOn?: string;
    guardThrows?: boolean;
  } = {},
): { query: RestoreDeps['query']; statements: string[] } {
  const statements: string[] = [];
  const query = async (statement: string) => {
    statements.push(statement);
    if (statement.includes('pg_stat_activity')) {
      if (overrides.guardThrows) {
        throw new Error('database is down');
      }
      return [{ count: overrides.connected ?? 0 }];
    }
    if (statement.includes('pg_tables')) {
      return [{ count: overrides.tables ?? 0 }];
    }
    if (statement.includes('__drizzle_migrations')) {
      if (overrides.migrations === 'throw') {
        throw new Error('journal unreadable');
      }
      return [{ count: overrides.migrations ?? CURRENT_SCHEMA }];
    }
    if (
      overrides.secretsThrowOn !== undefined &&
      statement.includes(overrides.secretsThrowOn)
    ) {
      throw new Error('table does not exist');
    }
    if (
      statement.includes('media_servers') ||
      statement.includes('indexers') ||
      statement.includes('download_clients')
    ) {
      const table = statement.includes('media_servers')
        ? 'media_servers'
        : statement.includes('indexers')
          ? 'indexers'
          : 'download_clients';
      // eslint-disable-next-line security/detect-object-injection -- table comes from the fixed credential-table names above
      return (overrides.secretsByTable?.[table] ?? []).map((secret) => ({ secret }));
    }
    throw new Error(`unexpected statement: ${statement}`);
  };
  return { query, statements };
}

function deps(dir: string, overrides: Partial<RestoreDeps> = {}): RestoreDeps {
  return {
    backupName: NAME,
    backupDir: dir,
    databaseUrl: DATABASE_URL,
    currentSchemaVersion: CURRENT_SCHEMA,
    redis: fakeRedis().ops,
    query: fakeQuery().query,
    ...overrides,
  };
}

async function writeDump(dir: string, name = NAME): Promise<void> {
  await writeFile(path.join(dir, name), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
}

async function writeManifest(
  dir: string,
  name: string,
  schemaVersion: number | null,
): Promise<void> {
  const record: BackupDto = {
    name,
    createdAt: '2026-12-26T16:30:00.000Z',
    sizeBytes: DUMP_BYTES.byteLength,
    mediarrVersion: '0.10.0',
    schemaVersion,
    postgresVersion: '18.7',
  };
  const manifestPath = path.join(dir, `${name.slice(0, -'.dump'.length)}.json`);
  await writeFile(manifestPath, JSON.stringify(record)); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
}

async function restoreFailure(input: RestoreDeps): Promise<RestoreError> {
  const result = await runRestore(input).then(
    (summary) => {
      throw new Error(`expected a refusal, got a summary: ${JSON.stringify(summary)}`);
    },
    (error: unknown) => error,
  );
  expect(result).toBeInstanceOf(RestoreError);
  return result as RestoreError;
}

describe('runRestore refusals (#569)', () => {
  it('refuses a name that is not a server-generated backup name', async () => {
    const dir = await backupDir();
    const { spawn, calls } = fakeSpawn();
    const { query, statements } = fakeQuery();
    const error = await restoreFailure(
      deps(dir, { backupName: '../evil.dump', toolSpawn: spawn, query }),
    );
    expect(error.code).toBe('invalid_name');
    expect(error.databaseChanged).toBe(false);
    expect(calls).toHaveLength(0);
    expect(statements).toHaveLength(0);
  });

  it('refuses a backup that is not in the directory', async () => {
    const dir = await backupDir();
    const { spawn, calls } = fakeSpawn();
    const error = await restoreFailure(deps(dir, { toolSpawn: spawn }));
    expect(error.code).toBe('backup_not_found');
    expect(calls).toHaveLength(0);
  });

  it('refuses a damaged archive before touching the database', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn, calls } = fakeSpawn({ listCode: 1 });
    const redis = fakeRedis();
    const { query, statements } = fakeQuery();
    const error = await restoreFailure(
      deps(dir, { toolSpawn: spawn, redis: redis.ops, query }),
    );
    expect(error.code).toBe('restore_file_invalid');
    expect(error.databaseChanged).toBe(false);
    // Only the --list probe ran; no restore, no queries, no Redis touches.
    expect(calls.map((call) => call.args[0])).toEqual(['--list']);
    expect(statements).toHaveLength(0);
    expect(redis.state.patterns).toHaveLength(0);
  });

  it('refuses when pg_restore never starts', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn({ neverStarts: true });
    const error = await restoreFailure(deps(dir, { toolSpawn: spawn }));
    expect(error.code).toBe('pg_restore_missing');
  });

  it('refuses a backup from a newer schema and leaves the database alone', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    await writeManifest(dir, NAME, CURRENT_SCHEMA + 10);
    const { spawn, calls } = fakeSpawn();
    const { query, statements } = fakeQuery();
    const redis = fakeRedis();
    const error = await restoreFailure(
      deps(dir, { toolSpawn: spawn, query, redis: redis.ops }),
    );
    expect(error.code).toBe('restore_schema_too_new');
    expect(error.detail).toContain(`schema v${CURRENT_SCHEMA + 10}`);
    expect(error.databaseChanged).toBe(false);
    // The archive was checked, then the refusal — no restore, no queries.
    expect(calls.map((call) => call.args[0])).toEqual(['--list']);
    expect(statements).toHaveLength(0);
    expect(redis.state.patterns).toHaveLength(0);
  });

  it('refuses while another connection holds the database', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn, calls } = fakeSpawn();
    const { query } = fakeQuery({ connected: 2 });
    const error = await restoreFailure(deps(dir, { toolSpawn: spawn, query }));
    expect(error.code).toBe('restore_database_connected');
    expect(error.detail).toContain('2 other connection(s)');
    expect(error.databaseChanged).toBe(false);
    expect(calls.map((call) => call.args[0])).toEqual(['--list']);
  });

  it('refuses when the target database does not answer', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const { query } = fakeQuery({ guardThrows: true });
    const error = await restoreFailure(deps(dir, { toolSpawn: spawn, query }));
    expect(error.code).toBe('restore_database_unreachable');
    expect(error.databaseChanged).toBe(false);
  });

  it('refuses a non-empty database when nobody confirms', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn, calls } = fakeSpawn();
    const { query } = fakeQuery({ tables: 3 });
    const prompts: string[] = [];
    const error = await restoreFailure(
      deps(dir, {
        toolSpawn: spawn,
        query,
        confirm: async (prompt) => {
          prompts.push(prompt);
          return false;
        },
      }),
    );
    expect(error.code).toBe('restore_confirmation_required');
    expect(error.detail).toContain('--yes');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('not empty');
    expect(calls.map((call) => call.args[0])).toEqual(['--list']);
  });

  it('refuses a non-empty database when nothing can ask', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const { query } = fakeQuery({ tables: 3 });
    const error = await restoreFailure(deps(dir, { toolSpawn: spawn, query }));
    expect(error.code).toBe('restore_confirmation_required');
    expect(error.databaseChanged).toBe(false);
  });

  it('reports a halfway failure as rolled back and unchanged, carrying the tool\'s words', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn({
      restoreCode: 1,
      restoreStderr: 'pg_restore: error: could not execute query',
    });
    const redis = fakeRedis();
    const error = await restoreFailure(
      deps(dir, { toolSpawn: spawn, redis: redis.ops }),
    );
    expect(error.code).toBe('restore_failed');
    expect(error.detail).toContain('rolled back');
    expect(error.detail).toContain('unchanged');
    expect(error.databaseChanged).toBe(false);
    // The tool's stderr rides along for diagnosis; it cannot hold the
    // password because the connection is environment-based.
    expect(error.toolStderr).toContain('pg_restore: error');
    expect(error.toolStderr).not.toContain(PASSWORD);
    expect(redis.state.patterns).toHaveLength(0);
  });

  it('says clearly when the database was replaced but Redis failed', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const redis = fakeRedis({ flushFails: true });
    const error = await restoreFailure(deps(dir, { toolSpawn: spawn, redis: redis.ops }));
    expect(error.code).toBe('redis_flush_failed');
    // The archive was applied: the report must not claim an untouched one.
    expect(error.databaseChanged).toBe(true);
    expect(error.detail).toContain('--yes');
  });
});

describe('runRestore version handling (#569)', () => {
  it('proceeds on an older schema and says migrations apply at the next start', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    await writeManifest(dir, NAME, CURRENT_SCHEMA - 6);
    const { spawn } = fakeSpawn();
    const lines: string[] = [];
    const summary = await runRestore(
      deps(dir, { toolSpawn: spawn, report: (line) => lines.push(line) }),
    );
    expect(summary.backupSchemaVersion).toBe(CURRENT_SCHEMA - 6);
    expect(lines.some((line) => line.includes('pending migrations apply'))).toBe(true);
  });

  it('proceeds on a manifest-less dump with an unknown-version warning', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const lines: string[] = [];
    const summary = await runRestore(
      deps(dir, { toolSpawn: spawn, report: (line) => lines.push(line) }),
    );
    expect(summary.backupSchemaVersion).toBeNull();
    expect(lines.some((line) => line.startsWith('warning:') && line.includes('schema version is unknown'))).toBe(true);
  });

  it('proceeds when the manifest matches this version', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    await writeManifest(dir, NAME, CURRENT_SCHEMA);
    const { spawn } = fakeSpawn();
    const lines: string[] = [];
    await runRestore(deps(dir, { toolSpawn: spawn, report: (line) => lines.push(line) }));
    expect(lines.some((line) => line.includes("matches this version's schema"))).toBe(true);
  });
});

describe('runRestore confirmation (#569)', () => {
  it('restores a non-empty database once the operator confirms', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn, calls } = fakeSpawn();
    const { query } = fakeQuery({ tables: 3 });
    const summary = await runRestore(
      deps(dir, {
        toolSpawn: spawn,
        query,
        confirm: async () => true,
      }),
    );
    expect(summary.migrationsAfter).toBe(CURRENT_SCHEMA);
    expect(calls.map((call) => call.args[0])).toEqual(['--list', '--no-owner']);
  });

  it('takes --yes as the confirmation without asking', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn, calls } = fakeSpawn();
    const { query } = fakeQuery({ tables: 3 });
    let asked = false;
    await runRestore(
      deps(dir, {
        toolSpawn: spawn,
        query,
        yes: true,
        confirm: async () => {
          asked = true;
          return true;
        },
      }),
    );
    expect(asked).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it('restores an empty database without asking', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const { query } = fakeQuery({ tables: 0 });
    let asked = false;
    await runRestore(
      deps(dir, {
        toolSpawn: spawn,
        query,
        confirm: async () => {
          asked = true;
          return true;
        },
      }),
    );
    expect(asked).toBe(false);
  });
});

describe('runRestore the restore itself (#569)', () => {
  it('runs pg_restore in one transaction against the archive, with the password in the environment', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn, calls } = fakeSpawn();
    const summary = await runRestore(deps(dir, { toolSpawn: spawn }));

    expect(summary).toMatchObject({ name: NAME, sessionsRemoved: 0, credentials: null });
    expect(calls).toHaveLength(2);
    const restoreCall = calls[1];
    expect(restoreCall?.command).toBe('pg_restore');
    // Verified against PostgreSQL 18.7: the archive is the POSITIONAL
    // argument (-f/--file is pg_restore's OUTPUT file), and the target
    // database needs an explicit --dbname= — the connection itself still
    // rides in the libpq environment, so no password reaches an argv.
    expect(restoreCall?.args).toEqual([
      '--no-owner',
      '--clean',
      '--if-exists',
      '--single-transaction',
      '--exit-on-error',
      '--dbname=mediarr',
      path.join(dir, NAME),
    ]);
    // The password rides in the libpq environment, never an argv (#569).
    expect(restoreCall?.env.PGPASSWORD).toBe(PASSWORD);
    for (const call of calls) {
      expect(call.args).not.toContain(PASSWORD);
      expect(call.args.join(' ')).not.toContain(PASSWORD);
    }
  });

  it('never lets the database password reach a report line or the summary', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const lines: string[] = [];
    const summary = await runRestore(
      deps(dir, {
        toolSpawn: spawn,
        credentialKey: KEY,
        query: fakeQuery({
          secretsByTable: { media_servers: [encryptSecret(KEY, 'tok')] },
        }).query,
        report: (line) => lines.push(line),
      }),
    );
    for (const line of lines) {
      expect(line).not.toContain(PASSWORD);
    }
    expect(JSON.stringify(summary)).not.toContain(PASSWORD);
    expect(JSON.stringify(summary)).not.toContain('tok');
  });

  it('clears the sessions and the queue, and counts what it removed', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const redis = fakeRedis({ sessionKeys: ['session:one', 'session:two'] });
    const summary = await runRestore(deps(dir, { toolSpawn: spawn, redis: redis.ops }));
    expect(redis.state.patterns).toEqual(['session:*']);
    expect(redis.state.removed).toEqual(['session:one', 'session:two']);
    expect(redis.state.obliterated).toBe(true);
    expect(summary.sessionsRemoved).toBe(2);
  });

  it('reports the restored database\'s migration count, or warns when unreadable', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const older = await runRestore(deps(dir, { toolSpawn: spawn, query: fakeQuery({ migrations: 30 }).query }));
    expect(older.migrationsAfter).toBe(30);
    const unreadable = await runRestore(deps(dir, { toolSpawn: spawn, query: fakeQuery({ migrations: 'throw' }).query }));
    expect(unreadable.migrationsAfter).toBeNull();
  });
});

describe('runRestore the credentials report (#569)', () => {
  it('counts the stored credentials that decrypt with the current key', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const summary = await runRestore(
      deps(dir, {
        toolSpawn: spawn,
        credentialKey: KEY,
        query: fakeQuery({
          secretsByTable: {
            media_servers: [encryptSecret(KEY, 'media-token')],
            indexers: [encryptSecret(KEY, 'indexer-key')],
            download_clients: [encryptSecret(OTHER_KEY, 'download-password')],
          },
        }).query,
      }),
    );
    expect(summary.credentials).toEqual({ total: 3, failed: 1 });
  });

  it('skips the check without CREDENTIAL_KEY and says so', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const lines: string[] = [];
    const summary = await runRestore(
      deps(dir, { toolSpawn: spawn, report: (line) => lines.push(line) }),
    );
    expect(summary.credentials).toBeNull();
    expect(lines.some((line) => line.includes('CREDENTIAL_KEY is not set'))).toBe(true);
  });

  it('survives a dump whose credential tables the check cannot read', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const summary = await runRestore(
      deps(dir, {
        toolSpawn: spawn,
        credentialKey: KEY,
        query: fakeQuery({
          secretsByTable: { media_servers: [encryptSecret(KEY, 'media-token')] },
          secretsThrowOn: 'download_clients',
        }).query,
      }),
    );
    // media_servers and indexers answered; download_clients does not exist
    // in this old dump — the restore still finishes with what it found.
    expect(summary.credentials).toEqual({ total: 1, failed: 0 });
  });

  it('refuses nothing over the credentials report — a wrong key is a count, not a failure', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const summary = await runRestore(
      deps(dir, {
        toolSpawn: spawn,
        credentialKey: OTHER_KEY,
        query: fakeQuery({
          secretsByTable: { media_servers: [encryptSecret(KEY, 'tok')] },
        }).query,
      }),
    );
    expect(summary.credentials).toEqual({ total: 1, failed: 1 });
  });
});

