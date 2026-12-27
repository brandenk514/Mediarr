import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { BACKUP_DTO, type BackupDto } from '@mediarr/shared';
import { decryptSecret } from '../lib/crypto.js';
import { BACKUP_NAME_PATTERN, libpqEnv, spawnTool, type ToolSpawn } from './service.js';

/**
 * The restore command engine (#569): a backup #568 wrote comes back through
 * a documented command, run while the server is stopped — restoring replaces
 * the database under a running server, so there is no restore in the UI
 * (owner decision, #438).
 *
 * Every refusal happens before pg_restore touches anything: the name is
 * validated against the server-generated shape, the archive must parse
 * (`pg_restore --list`, the same check the backup runs before the rename), a
 * manifest from a schema newer than this version is refused, the target
 * database must have no other connection — a server the operator forgot to
 * stop shows up here — and a non-empty database asks for confirmation. The
 * restore itself runs in a single transaction with --clean --if-exists, so a
 * failure halfway rolls back and leaves the old data in place.
 *
 * Afterwards the command clears what Redis holds for the pre-restore world —
 * login sessions and the job queue — so nobody keeps a session or a queued
 * job that points at a row that may be gone, and it reports whether the
 * restored credentials still decrypt with the current CREDENTIAL_KEY. Only
 * counts ever reach the output, never a secret: the database password rides
 * to pg_restore in the libpq environment (#568), and the credential report
 * counts decrypt outcomes without reading a plaintext into a log line.
 *
 * An older backup lands on the older schema on purpose: the server migrates
 * it forward at the next start, the same path the upgrade guard exercises.
 */

/** A static refusal the CLI maps to an exit code and one line of output. */
export type RestoreErrorCode =
  | 'invalid_name'
  | 'backup_not_found'
  | 'pg_restore_missing'
  | 'restore_file_invalid'
  | 'restore_schema_too_new'
  | 'restore_database_unreachable'
  | 'restore_database_connected'
  | 'restore_confirmation_required'
  | 'restore_failed'
  | 'redis_flush_failed';

export class RestoreError extends Error {
  constructor(
    readonly code: RestoreErrorCode,
    /** A static, human-readable explanation; the CLI prints it verbatim. */
    readonly detail: string,
    /** True only once pg_restore has applied the archive. */
    readonly databaseChanged: boolean,
    /**
     * The tool's own stderr, when the failure came from pg_restore. The
     * connection rides in the libpq environment, so no password can be in
     * it — and an operator diagnosing a refused restore needs the tool's
     * words, not a code alone.
     */
    readonly toolStderr?: string,
  ) {
    super(code);
    this.name = 'RestoreError';
  }
}

/**
 * The Redis surface the flush needs, so the command is testable without a
 * live Redis: list sessions by pattern, remove them, and empty the Mediarr
 * BullMQ queue (waiting, delayed and scheduled jobs included — a queued job
 * may point at a row the restore just replaced).
 */
export interface RestoreRedis {
  /** Every key matching a pattern, gathered with SCAN (never KEYS). */
  listKeys(pattern: string): Promise<string[]>;
  removeKeys(keys: string[]): Promise<void>;
  clearQueue(): Promise<void>;
}

export interface RestoreDeps {
  /** The backup to restore: a server-generated backup-<stamp>.dump name. */
  backupName: string;
  /** The mounted backup volume's directory (BACKUP_DIR, #568). */
  backupDir: string;
  /** The database to restore into; parsed into libpq environment variables. */
  databaseUrl: string;
  /** Migration count the running source tree carries (journal entries). */
  currentSchemaVersion: number;
  /** For the stored-credentials report; absent means "cannot check". */
  credentialKey?: string;
  redis: RestoreRedis;
  /** Runs one static SQL statement against the target database. */
  query: (statement: string) => Promise<Array<Record<string, unknown>>>;
  toolSpawn?: ToolSpawn;
  /** Skips the confirmation a non-empty database asks for. */
  yes?: boolean;
  /** Asks the operator to confirm; absent means nobody can ask. */
  confirm?: (prompt: string) => Promise<boolean>;
  /** Progress and warning lines; the CLI prints them as they arrive. */
  report?: (line: string) => void;
}

export interface RestoreSummary {
  name: string;
  /** The manifest's migration count; null for a manifest-less dump. */
  backupSchemaVersion: number | null;
  /** The restored database's migration count; null when unreadable. */
  migrationsAfter: number | null;
  sessionsRemoved: number;
  /** Null when the check was skipped (no CREDENTIAL_KEY). */
  credentials: { total: number; failed: number } | null;
}

/** Login sessions are the only persistent-per-user Redis keys (#568). */
const SESSION_KEY_PATTERN = 'session:*';

/**
 * The restore invocation: one transaction, so a failure halfway rolls the
 * whole thing back and the old data stays in place (#569 acceptance).
 * --clean --if-exists lets a confirmed restore replace a database that is
 * not empty without tripping over the objects already in it; --no-owner
 * keeps a dump restored under a different role working; --exit-on-error
 * stops at the first problem instead of limping on.
 *
 * Verified against PostgreSQL 18.7 with a real dump (#569): the archive
 * is the POSITIONAL file argument — -f/--file is pg_restore's OUTPUT
 * file, never the input archive — and the target database must be named
 * with --dbname= explicitly, because the option check behind pg_restore's
 * "one of -d/--dbname and -f/--file must be specified" error does not
 * count the PGDATABASE environment fallback. The connection itself (host,
 * user, password, TLS parameters) still rides in the libpq environment
 * exactly like the pg_dump run (#568), so no password reaches an argv.
 */
const RESTORE_FLAGS = [
  '--no-owner',
  '--clean',
  '--if-exists',
  '--single-transaction',
  '--exit-on-error',
];

const CONNECTED_SQL =
  'SELECT count(*)::int AS count FROM pg_stat_activity ' +
  "WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'";

const NON_EMPTY_SQL =
  "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')";

const MIGRATION_COUNT_SQL = 'SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations';

/**
 * The three places a credential is stored encrypted (#569): media-server
 * tokens, indexer API keys and download-client passwords. Queried one table
 * at a time so a dump older than one of them simply contributes nothing.
 */
const CREDENTIAL_QUERIES = [
  'SELECT credential AS secret FROM media_servers WHERE credential IS NOT NULL',
  'SELECT api_key AS secret FROM indexers WHERE api_key IS NOT NULL',
  'SELECT password AS secret FROM download_clients WHERE password IS NOT NULL',
];

function manifestNameFor(name: string): string {
  return `${name.slice(0, -'.dump'.length)}.json`;
}

/** The manifest beside a dump, or null when absent or unreadable (#568's shape). */
async function readManifestRecord(backupDir: string, name: string): Promise<BackupDto | null> {
  try {
    const raw = await readFile(path.join(backupDir, manifestNameFor(name)), 'utf8'); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; names match BACKUP_NAME_PATTERN
    const parsed = BACKUP_DTO.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function countOf(rows: Array<Record<string, unknown>>): number {
  return Number(rows[0]?.['count'] ?? 0);
}

export async function runRestore(deps: RestoreDeps): Promise<RestoreSummary> {
  const spawn = deps.toolSpawn ?? spawnTool;
  const report = deps.report ?? (() => undefined);
  // The password reaches pg_restore through the environment only — never a
  // tool argv, so it cannot appear in the process list (#569 acceptance).
  const env = libpqEnv(deps.databaseUrl);

  if (!BACKUP_NAME_PATTERN.test(deps.backupName)) {
    throw new RestoreError(
      'invalid_name',
      'the backup name must be a server-generated backup-<stamp>.dump name, as GET /api/v1/backups lists it',
      false,
    );
  }
  const filePath = path.join(deps.backupDir, deps.backupName);
  try {
    await stat(filePath); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; names match BACKUP_NAME_PATTERN
  } catch {
    throw new RestoreError(
      'backup_not_found',
      `no backup named ${deps.backupName} is in the backup directory`,
      false,
    );
  }

  // A truncated or foreign file lists as a good backup until the restore
  // trips over it mid-archive; checking here keeps the database untouched.
  const listed = await spawn('pg_restore', ['--list', filePath], env);
  if (listed.code === null) {
    throw new RestoreError(
      'pg_restore_missing',
      'pg_restore did not start — the server image must ship the Postgres 18 client',
      false,
    );
  }
  if (listed.code !== 0) {
    throw new RestoreError(
      'restore_file_invalid',
      'the backup archive does not parse — the file is damaged or not a pg_dump custom-format dump',
      false,
    );
  }

  // The manifest is the only version evidence a dump carries. A newer
  // schema means the backup came from a newer Mediarr: this version could
  // not run against it, let alone migrate it, so the restore is refused
  // before anything is touched (#569 acceptance).
  const manifest = await readManifestRecord(deps.backupDir, deps.backupName);
  const backupSchemaVersion = manifest?.schemaVersion ?? null;
  if (backupSchemaVersion !== null && backupSchemaVersion > deps.currentSchemaVersion) {
    throw new RestoreError(
      'restore_schema_too_new',
      `the backup carries schema v${backupSchemaVersion} but this Mediarr carries v${deps.currentSchemaVersion} — run the newer Mediarr first, then restore`,
      false,
    );
  }
  if (backupSchemaVersion === null) {
    report(
      'warning: the backup has no usable manifest — its schema version is unknown, so a dump from a newer Mediarr cannot be ruled out',
    );
  } else if (backupSchemaVersion < deps.currentSchemaVersion) {
    report(
      `the backup carries schema v${backupSchemaVersion}; this Mediarr carries v${deps.currentSchemaVersion} — pending migrations apply at the next server start`,
    );
  } else {
    report(`the backup matches this version's schema (v${backupSchemaVersion})`);
  }

  // A server the operator forgot to stop is still connected; so is any
  // other client. Refuse rather than restore under a live writer.
  let otherConnections: number;
  try {
    otherConnections = countOf(await deps.query(CONNECTED_SQL));
  } catch {
    throw new RestoreError(
      'restore_database_unreachable',
      'the target database did not answer — the restore cannot check what it would replace',
      false,
    );
  }
  if (otherConnections > 0) {
    throw new RestoreError(
      'restore_database_connected',
      `${otherConnections} other connection(s) are open on the target database — stop the server (docker compose stop server), close stray sessions, then run the restore again`,
      false,
    );
  }

  let tables: number;
  try {
    tables = countOf(await deps.query(NON_EMPTY_SQL));
  } catch {
    throw new RestoreError(
      'restore_database_unreachable',
      'the target database did not answer — the restore cannot check what it would replace',
      false,
    );
  }
  if (tables > 0) {
    // Replacing a database that holds data is the one irreversible act in
    // here; it happens only after an explicit yes (#569 acceptance).
    const confirmed =
      deps.yes === true ||
      (deps.confirm !== undefined &&
        (await deps.confirm(
          'the target database is not empty — restoring replaces its contents with the backup. Type "restore" to continue: ',
        )));
    if (!confirmed) {
      throw new RestoreError(
        'restore_confirmation_required',
        'the target database is not empty — run the command again with --yes to confirm the replacement',
        false,
      );
    }
  }

  const restored = await spawn(
    'pg_restore',
    [...RESTORE_FLAGS, `--dbname=${env.PGDATABASE ?? ''}`, filePath],
    env,
  );
  if (restored.code === null) {
    throw new RestoreError(
      'pg_restore_missing',
      'pg_restore did not start — the server image must ship the Postgres 18 client',
      false,
    );
  }
  if (restored.code !== 0) {
    // The single transaction aborted: every statement, the drops included,
    // rolled back — whatever was there before is exactly what is there now.
    throw new RestoreError(
      'restore_failed',
      'pg_restore reported errors — the single-transaction restore rolled back and the database is unchanged',
      false,
      restored.stderr,
    );
  }

  // From here the database holds the backup's world; a failure below is
  // reported as "restored but unfinished", never as an untouched database.
  // The catch never completes, so the assignment below is the only way to
  // reach the summary — no initializer would be a value nothing reads.
  let sessionsRemoved: number;
  try {
    const sessionKeys = await deps.redis.listKeys(SESSION_KEY_PATTERN);
    if (sessionKeys.length > 0) {
      await deps.redis.removeKeys(sessionKeys);
    }
    sessionsRemoved = sessionKeys.length;
    await deps.redis.clearQueue();
  } catch {
    throw new RestoreError(
      'redis_flush_failed',
      'the database was restored, but clearing Redis sessions and queued jobs failed — fix Redis, then run the restore again with --yes to finish the cleanup',
      true,
    );
  }

  let migrationsAfter: number | null = null;
  try {
    migrationsAfter = countOf(await deps.query(MIGRATION_COUNT_SQL));
  } catch {
    // Unreadable journal: say nothing more — the CLI warns from null.
  }

  let credentials: { total: number; failed: number } | null = null;
  if (deps.credentialKey === undefined) {
    report('CREDENTIAL_KEY is not set — the stored credentials could not be checked');
  } else {
    const secrets: string[] = [];
    for (const statement of CREDENTIAL_QUERIES) {
      try {
        for (const row of await deps.query(statement)) {
          const secret = row['secret'];
          if (typeof secret === 'string') {
            secrets.push(secret);
          }
        }
      } catch {
        // A table this old dump does not have holds no credentials, and a
        // query failure here must not fail a finished restore.
      }
    }
    let failed = 0;
    for (const secret of secrets) {
      try {
        decryptSecret(deps.credentialKey, secret);
      } catch {
        // A wrong key fails the GCM tag loudly; the count is the report.
        failed += 1;
      }
    }
    credentials = { total: secrets.length, failed };
  }

  return {
    name: deps.backupName,
    backupSchemaVersion,
    migrationsAfter,
    sessionsRemoved,
    credentials,
  };
}