import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { BackupDto } from '@mediarr/shared';
import { encryptSecret } from '../lib/crypto.js';
import type { ToolSpawn } from './service.js';
import {
  applyArchiveDefault,
  PRE_RESTORE_SQL,
  ROLLBACK_SENTINEL_SQL,
  RestoreError,
  countMigrationRows,
  migrationProbeArgs,
  pgRestoreSqlArgs,
  psqlArgs,
  runRestore,
  type ApplyArchive,
  type RestoreDeps,
  type RestoreRedis,
} from './restore.js';

// The default apply pipeline spawns the real pg_restore and psql; the mock
// lets the tests below drive those spawns and pin the wiring itself — the
// emptying reaching psql's stdin, the sentinel following a dead pg_restore.
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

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

/** The probe's SQL output for a journal carrying `rows` migration rows —
 * the shape PostgreSQL 18.7's pg_restore actually writes, `\restrict` and
 * `\unrestrict` included. */
function copyBlockOfRows(rows: number): string {
  const lines = [
    '\\restrict ci-test-token',
    'COPY drizzle.__drizzle_migrations (id, hash, created_at) FROM stdin;',
  ];
  for (let index = 1; index <= rows; index += 1) {
    lines.push(`${index}\thashi\t${index * 1000}`);
  }
  lines.push('\\.', '\\unrestrict ci-test-token');
  return `${lines.join('\n')}\n`;
}

/**
 * The tool stand-in: --list parses whatever was written unless told
 * otherwise, and the version probe answers with the configured COPY block.
 * The restore itself no longer runs through here — it is the applyArchive
 * seam (#569 review).
 */
function fakeSpawn(
  overrides: {
    listCode?: number;
    probeCode?: number;
    /** Rows the probe's COPY block carries; defaults to this version's. */
    probeRows?: number;
    /** Raw probe stdout, replacing the generated COPY block. */
    probeStdout?: string;
    probeStderr?: string;
    neverStarts?: boolean;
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
    if (args[0] === '--data-only') {
      return {
        code: overrides.probeCode ?? 0,
        stdout: overrides.probeStdout ?? copyBlockOfRows(overrides.probeRows ?? CURRENT_SCHEMA),
        stderr: overrides.probeStderr ?? '',
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { spawn, calls };
}

/**
 * The apply seam: records what it was asked to empty-and-restore, and
 * answers with the configured exit codes. The real pipeline streams
 * pg_restore into psql (#569 review); the CI restore job runs the real one.
 */
function fakeApply(
  overrides: { psql?: number | null; pgRestore?: number | null; stderr?: string } = {},
): { apply: ApplyArchive; calls: { filePath: string; env: NodeJS.ProcessEnv }[] } {
  const calls: { filePath: string; env: NodeJS.ProcessEnv }[] = [];
  const apply: ApplyArchive = async (filePath, env) => {
    calls.push({ filePath, env });
    return {
      // An explicit null means "the tool never started"; undefined means
      // the default success. ?? would collapse the two.
      psql: overrides.psql === undefined ? 0 : overrides.psql,
      pgRestore: overrides.pgRestore === undefined ? 0 : overrides.pgRestore,
      stderr: overrides.stderr ?? '',
    };
  };
  return { apply, calls };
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
    applyArchive: fakeApply().apply,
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

  it('refuses a manifest-less backup from a newer schema — the archive is the evidence', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    // No manifest beside the dump: the API only downloads the .dump, so a
    // backup moved to another machine usually looks exactly like this
    // (#569 review). The version comes from the archive itself.
    const { spawn, calls } = fakeSpawn({ probeRows: CURRENT_SCHEMA + 10 });
    const { query, statements } = fakeQuery();
    const redis = fakeRedis();
    const { apply, calls: applyCalls } = fakeApply();
    const error = await restoreFailure(
      deps(dir, { toolSpawn: spawn, query, redis: redis.ops, applyArchive: apply }),
    );
    expect(error.code).toBe('restore_schema_too_new');
    expect(error.detail).toContain(`schema v${CURRENT_SCHEMA + 10}`);
    expect(error.databaseChanged).toBe(false);
    // The archive was checked, then the refusal — no apply, no queries.
    expect(calls.map((call) => call.args[0])).toEqual(['--list', '--data-only']);
    expect(calls[1]?.args).toEqual(migrationProbeArgs(path.join(dir, NAME)));
    expect(applyCalls).toHaveLength(0);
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
    expect(calls.map((call) => call.args[0])).toEqual(['--list', '--data-only']);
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
    expect(calls.map((call) => call.args[0])).toEqual(['--list', '--data-only']);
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

  it('reports a halfway failure as rolled back and unchanged, carrying the tools\' words', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const { apply, calls: applyCalls } = fakeApply({
      psql: 3,
      stderr: 'psql: error: unexpected end of copy file format',
    });
    const redis = fakeRedis();
    const error = await restoreFailure(
      deps(dir, { toolSpawn: spawn, redis: redis.ops, applyArchive: apply }),
    );
    expect(error.code).toBe('restore_failed');
    expect(error.detail).toContain('rolled back');
    expect(error.detail).toContain('unchanged');
    expect(error.databaseChanged).toBe(false);
    // The tools' stderr rides along for diagnosis; it cannot hold the
    // password because the connection is environment-based.
    expect(error.toolStderr).toContain('psql: error');
    expect(error.toolStderr).not.toContain(PASSWORD);
    expect(applyCalls).toHaveLength(1);
    expect(applyCalls[0]?.env.PGPASSWORD).toBe(PASSWORD);
    expect(redis.state.patterns).toHaveLength(0);
  });

  it('reports a dead pg_restore mid-archive the same way — the sentinel kept the rollback', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const { apply } = fakeApply({ psql: 3, pgRestore: 1 });
    const error = await restoreFailure(deps(dir, { toolSpawn: spawn, applyArchive: apply }));
    expect(error.code).toBe('restore_failed');
    expect(error.detail).toContain('rolled back');
    expect(error.databaseChanged).toBe(false);
  });

  it('reports a pipeline that never started as a missing tool', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn();
    const redis = fakeRedis();
    const { apply } = fakeApply({ psql: null, pgRestore: null });
    const error = await restoreFailure(
      deps(dir, { toolSpawn: spawn, redis: redis.ops, applyArchive: apply }),
    );
    expect(error.code).toBe('pg_restore_missing');
    expect(error.databaseChanged).toBe(false);
    // The database was never touched: the refusal came from the pipeline.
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
  it('reads the version from the archive, not the manifest — the archive wins', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    // A manifest beside the dump that disagrees with the archive: the
    // manifest never survives a download, so it is not evidence (#569
    // review) — the archive's own journal rows are. Six fewer rows than
    // this installation carries is an older backup; the server migrates
    // it forward at the next start.
    await writeManifest(dir, NAME, CURRENT_SCHEMA + 10);
    const { spawn } = fakeSpawn({ probeRows: CURRENT_SCHEMA - 6 });
    const lines: string[] = [];
    const summary = await runRestore(
      deps(dir, { toolSpawn: spawn, report: (line) => lines.push(line) }),
    );
    expect(summary.backupSchemaVersion).toBe(CURRENT_SCHEMA - 6);
    expect(lines.some((line) => line.includes('pending migrations apply'))).toBe(true);
  });

  it("checks a manifest-less download's version from the archive itself", async () => {
    const dir = await backupDir();
    await writeDump(dir);
    // The API only serves the .dump, so a downloaded backup usually looks
    // exactly like this — no manifest beside it (#569 review). The version
    // is read from the archive either way, and a matching one is reported
    // as matching — never as "unknown".
    const { spawn } = fakeSpawn();
    const lines: string[] = [];
    const summary = await runRestore(
      deps(dir, { toolSpawn: spawn, report: (line) => lines.push(line) }),
    );
    expect(summary.backupSchemaVersion).toBe(CURRENT_SCHEMA);
    expect(lines.some((line) => line.includes("matches this version's schema"))).toBe(true);
    expect(lines.some((line) => line.includes('schema version is unknown'))).toBe(false);
  });

  it('refuses an archive whose version cannot be read', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn, calls } = fakeSpawn({
      probeCode: 1,
      probeStderr: 'pg_restore: error: could not read from input file',
    });
    const { query, statements } = fakeQuery();
    const redis = fakeRedis();
    const { apply, calls: applyCalls } = fakeApply();
    const error = await restoreFailure(
      deps(dir, { toolSpawn: spawn, query, redis: redis.ops, applyArchive: apply }),
    );
    expect(error.code).toBe('restore_schema_version_unreadable');
    expect(error.detail).toContain('could not be read');
    expect(error.databaseChanged).toBe(false);
    // The tools' stderr rides along for diagnosis; it cannot hold the
    // password because the connection is environment-based.
    expect(error.toolStderr).toContain('could not read from input file');
    expect(error.toolStderr).not.toContain(PASSWORD);
    expect(calls.map((call) => call.args[0])).toEqual(['--list', '--data-only']);
    // Refused before the database or Redis was touched.
    expect(applyCalls).toHaveLength(0);
    expect(statements).toHaveLength(0);
    expect(redis.state.patterns).toHaveLength(0);
  });

  it('refuses an archive that carries no Mediarr journal', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn } = fakeSpawn({
      // A foreign dump parses fine (--list passes) but holds no drizzle
      // journal: no COPY block for the table, so no version to read — an
      // unreadable version is a refusal, not a warning (#569 review).
      probeStdout: '--\n-- PostgreSQL database dump\n--\n',
    });
    const { query, statements } = fakeQuery();
    const error = await restoreFailure(deps(dir, { toolSpawn: spawn, query }));
    expect(error.code).toBe('restore_schema_version_unreadable');
    expect(error.databaseChanged).toBe(false);
    expect(statements).toHaveLength(0);
  });
});

describe('countMigrationRows (#569)', () => {
  it('counts the rows between the journal COPY header and its terminator', () => {
    expect(countMigrationRows(copyBlockOfRows(37))).toBe(37);
    expect(countMigrationRows(copyBlockOfRows(0))).toBe(0);
  });

  it('returns null when the output carries no journal COPY block', () => {
    expect(countMigrationRows('')).toBeNull();
    expect(countMigrationRows('--\n-- PostgreSQL database dump\n--\n')).toBeNull();
  });

  it('returns null on a COPY block that never terminates', () => {
    const truncated = [
      '\\restrict ci-test-token',
      'COPY drizzle.__drizzle_migrations (id, hash, created_at) FROM stdin;',
      '1\thashi\t1000',
    ].join('\n');
    expect(countMigrationRows(truncated)).toBeNull();
  });
});

/** A stdin stand-in that records every write as its own chunk, so the order
 * the pipeline feeds psql is observable. */
class RecordingStdin extends Writable {
  readonly chunks: string[] = [];
  override _write(
    chunk: string | Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    callback();
  }
}

type FakeProc = EventEmitter & {
  stdin: RecordingStdin;
  stdout: PassThrough;
  stderr: PassThrough;
};

function fakeProc(): FakeProc {
  const proc = new EventEmitter();
  return Object.assign(proc, {
    stdin: new RecordingStdin(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
}

function mockToolPair(dumper: FakeProc, loader: FakeProc): void {
  vi.mocked(spawn).mockImplementation(((command: string) =>
    command === 'pg_restore' ? dumper : loader) as unknown as typeof spawn);
}

/** Lets every queued stream write and event land before assertions read. */
async function drain(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

describe('applyArchiveDefault (#569)', () => {
  it('feeds psql the emptying first, then the archive SQL — in one stream', async () => {
    const dumper = fakeProc();
    const loader = fakeProc();
    mockToolPair(dumper, loader);

    const pending = applyArchiveDefault('/tmp/backup.dump', {
      PGDATABASE: 'mediarr',
      PGPASSWORD: PASSWORD,
    });
    dumper.stdout.write('CREATE TABLE public.users (n int);\n');
    dumper.emit('close', 0);
    loader.emit('close', 0);
    const result = await pending;
    await drain();

    expect(result).toEqual({ psql: 0, pgRestore: 0, stderr: '' });
    const chunks = loader.stdin.chunks;
    // The emptying is queued into psql's stdin before the archive SQL can
    // be piped behind it — the schemas are dropped before the archive's
    // statements land, in the one transaction psql runs.
    expect(chunks[0]).toBe(PRE_RESTORE_SQL);
    expect(chunks.join('')).toContain('CREATE TABLE public.users');
    // A success writes no sentinel: psql receives the COMMIT on EOF.
    expect(chunks.join('')).not.toContain(ROLLBACK_SENTINEL_SQL);
  });

  it('writes the rollback sentinel — ending the open COPY first — when pg_restore dies mid-archive, and labels the tools\' stderr', async () => {
    const dumper = fakeProc();
    const loader = fakeProc();
    mockToolPair(dumper, loader);

    const pending = applyArchiveDefault('/tmp/backup.dump', { PGDATABASE: 'mediarr' });
    // The death the review found: pg_restore stops mid-COPY — the stream
    // ends inside a data row, no terminator, and a cut in a trailing text
    // column would make the partial row plus the sentinel a valid row that
    // commits the half-restored database (#569 review).
    dumper.stdout.write('COPY public.movies (id, title, backdrop_path) FROM stdin;\n41\tMovie 41\t/backdro');
    dumper.stderr.write('pg_restore: error: boom\n');
    loader.stderr.write('psql: error: unexpected end of copy file format\n');
    await new Promise((resolve) => setImmediate(resolve));
    dumper.emit('close', 1);
    loader.emit('close', 3);
    const result = await pending;
    await drain();

    expect(result.psql).toBe(3);
    expect(result.pgRestore).toBe(1);
    // Both tools' words survive, each attributed to its tool — a tool that
    // prefixes its own messages may show the prefix twice; the label is
    // what guarantees the attribution.
    expect(result.stderr).toContain('pg_restore: error: boom');
    expect(result.stderr).toContain('psql: error: unexpected end of copy file format');
    const chunks = loader.stdin.chunks;
    expect(chunks[0]).toBe(PRE_RESTORE_SQL);
    // The sentinel is psql's last input: it always errors, so the single
    // transaction rolls the emptying — and any partial archive — back.
    expect(chunks[chunks.length - 1]).toBe(ROLLBACK_SENTINEL_SQL);
    // The partial row is terminated and the COPY ended before the statement
    // that errors arrives: fed as COPY data it would be swallowed, and the
    // half-restored database would commit behind the "unchanged" report.
    expect(chunks.join('')).toContain('/backdro\n\\.\nSELECT * FROM ci_pg_restore_failed_sentinel;\n');
  });

  it('reports a tool that never started as null codes', async () => {
    const dumper = fakeProc();
    const loader = fakeProc();
    mockToolPair(dumper, loader);

    const pending = applyArchiveDefault('/tmp/backup.dump', { PGDATABASE: 'mediarr' });
    dumper.emit('close', null);
    loader.emit('close', null);
    const result = await pending;
    await drain();

    // The engine maps a null psql code to pg_restore_missing.
    expect(result).toEqual({ psql: null, pgRestore: null, stderr: '' });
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
    expect(calls.map((call) => call.args[0])).toEqual(['--list', '--data-only']);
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
  it('applies the archive through the pipeline, with the password in the environment', async () => {
    const dir = await backupDir();
    await writeDump(dir);
    const { spawn, calls } = fakeSpawn();
    const { apply, calls: applyCalls } = fakeApply();
    const summary = await runRestore(deps(dir, { toolSpawn: spawn, applyArchive: apply }));

    expect(summary).toMatchObject({ name: NAME, sessionsRemoved: 0, credentials: null });
    // pg_restore runs twice — the --list check and the version probe — and
    // the emptying-and-restore pipeline is the applyArchive seam (#569
    // review); the CI restore job runs the real one.
    expect(calls.map((call) => call.args[0])).toEqual(['--list', '--data-only']);
    expect(applyCalls).toHaveLength(1);
    expect(applyCalls[0]?.filePath).toBe(path.join(dir, NAME));
    expect(applyCalls[0]?.env.PGPASSWORD).toBe(PASSWORD);
    // The password rides in the libpq environment, never an argv (#569).
    for (const call of calls) {
      expect(call.args).not.toContain(PASSWORD);
      expect(call.args.join(' ')).not.toContain(PASSWORD);
    }
  });

  it('builds the pipeline invocations with fixed arguments — the wipe and the sentinel included', () => {
    // Pinned against PostgreSQL 18.7's real tools (#569 review): the
    // archive is pg_restore's POSITIONAL argument (-f/--file is its OUTPUT
    // file), SQL-output mode connects to no database, and psql runs one
    // transaction that stops at the first error.
    expect(pgRestoreSqlArgs('/tmp/backup.dump')).toEqual([
      '--no-owner',
      '-f',
      '-',
      '/tmp/backup.dump',
    ]);
    expect(psqlArgs({ PGDATABASE: 'mediarr', PGPASSWORD: PASSWORD })).toEqual([
      '--single-transaction',
      '-v',
      'ON_ERROR_STOP=1',
      '--dbname=mediarr',
    ]);
    // The emptying drops both schemas outright — that is what removes the
    // tables an older backup does not contain (#569 review) — and the
    // sentinel is a statement that can never succeed, so a pg_restore that
    // dies mid-archive commits nothing.
    expect(PRE_RESTORE_SQL).toBe(
      'DROP SCHEMA IF EXISTS public CASCADE;\nDROP SCHEMA IF EXISTS drizzle CASCADE;\nCREATE SCHEMA public;',
    );
    // The sentinel ends any COPY the stream left open before the statement
    // that errors: pg_restore --list reads only the archive's table of
    // contents, so a partly copied backup reaches psql mid-COPY, and a
    // sentinel arriving as COPY data is swallowed — with the cut in a
    // trailing text column the half-restored database commits behind the
    // "unchanged" report (#569 review).
    expect(ROLLBACK_SENTINEL_SQL).toBe('\n\\.\nSELECT * FROM ci_pg_restore_failed_sentinel;\n');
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

