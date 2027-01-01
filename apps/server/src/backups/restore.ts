import { spawn as nodeSpawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { EMAIL_SETTINGS_KEY } from '../email/settings.js';
import { decryptSecret } from '../lib/crypto.js';
import { BACKUP_NAME_PATTERN, libpqEnv, spawnTool, type ToolSpawn } from './service.js';

/**
 * The restore command engine (#569): a backup #568 wrote comes back through
 * a documented command, run while the server is stopped — restoring replaces
 * the database under a running server, so there is no restore in the UI
 * (owner decision, #438).
 *
 * Every refusal happens before anything touches the database: the name is
 * validated against the server-generated shape, the archive must parse
 * (`pg_restore --list`, the same check the backup runs before the rename),
 * the schema version the archive itself carries is checked — the migration
 * journal's row count inside the dump, read with `pg_restore --data-only`,
 * because a manifest never survives a download but the archive always
 * travels with its journal (#569 review) — the target database must have no
 * other connection (a server the operator forgot to stop shows up here), and
 * a non-empty database asks for confirmation.
 *
 * The restore itself empties the database and applies the archive in one
 * transaction: pg_restore writes the archive's SQL, and psql feeds it in
 * after the public and drizzle schemas are dropped. Tables the backup does
 * not contain are therefore removed — a restore is a full replacement, not
 * an overwrite — and a failure halfway rolls the emptying back with the
 * restore and leaves the old data in place.
 *
 * Afterwards the command clears what Redis holds for the pre-restore world —
 * login sessions and the job queue, jobs that were running when the server
 * stopped included — so nobody keeps a session or a queued job that points
 * at a row that may be gone, and it reports whether the restored credentials
 * still decrypt with the current CREDENTIAL_KEY. Only counts ever reach the
 * output, never a secret: the database password rides to the tools in the
 * libpq environment (#568), and the credential report counts decrypt
 * outcomes without reading a plaintext into a log line.
 *
 * An older backup lands on the older schema on purpose: the server migrates
 * it forward at the next start, the same path the upgrade guard exercises —
 * and the emptying is what makes that safe, because the newer database's
 * own tables are gone before those migrations run again.
 */

/** A static refusal the CLI maps to an exit code and one line of output. */
export type RestoreErrorCode =
  | 'invalid_name'
  | 'backup_not_found'
  | 'pg_restore_missing'
  | 'restore_file_invalid'
  | 'restore_schema_too_new'
  | 'restore_schema_version_unreadable'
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
    /** True only once the archive has been applied to the database. */
    readonly databaseChanged: boolean,
    /**
     * The tools' own stderr, when the failure came from pg_restore or psql.
     * The connection rides in the libpq environment, so no password can be
     * in it — and an operator diagnosing a refused restore needs the tools'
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
  /**
   * Empties the target database and applies the archive in one transaction
   * (#569 review). Injected so the command is testable without Postgres;
   * the default streams pg_restore's SQL into psql.
   */
  applyArchive?: ApplyArchive;
  /** Skips the confirmation a non-empty database asks for. */
  yes?: boolean;
  /** Asks the operator to confirm; absent means nobody can ask. */
  confirm?: (prompt: string) => Promise<boolean>;
  /** Progress and warning lines; the CLI prints them as they arrive. */
  report?: (line: string) => void;
}

export interface RestoreSummary {
  name: string;
  /**
   * The archive's migration count — the schema version the backup was
   * taken at, read from the journal the dump carries itself (#569 review).
   */
  backupSchemaVersion: number;
  /** The restored database's migration count; null when unreadable. */
  migrationsAfter: number | null;
  sessionsRemoved: number;
  /** Null when the check was skipped (no CREDENTIAL_KEY). */
  credentials: { total: number; failed: number } | null;
}

/** Login sessions are the only persistent-per-user Redis keys (#568). */
const SESSION_KEY_PATTERN = 'session:*';

/**
 * The archive's own version probe: the migration journal's row count inside
 * the dump (#569 review). A manifest never survives a download — the API
 * only serves the `.dump` — but the archive always travels with the journal
 * it was taken from, so the count is the version evidence for every backup.
 * `-f -` writes the SQL to standard output: -f/--file is pg_restore's OUTPUT
 * file, and the option check behind its "one of -d/--dbname and -f/--file
 * must be specified" error does not count the PGDATABASE environment
 * fallback. SQL-output mode connects to no database, so the probe runs
 * before the target is even checked.
 */
export function migrationProbeArgs(filePath: string): string[] {
  return ['--data-only', '-n', 'drizzle', '-t', '__drizzle_migrations', '-f', '-', filePath];
}

/**
 * Counts the migration rows in a probe's SQL output: the lines between the
 * journal table's COPY header and its terminator. Null when the output
 * carries no COPY block for that table — the archive does not hold a
 * Mediarr journal, so its version cannot be read, and a version that
 * cannot be read is a refusal, not a warning (#569 review).
 */
export function countMigrationRows(stdout: string): number | null {
  let inside = false;
  let count = 0;
  for (const line of stdout.split('\n')) {
    if (!inside) {
      if (line.startsWith('COPY drizzle.__drizzle_migrations ')) {
        inside = true;
      }
    } else if (line === '\\.') {
      return count;
    } else {
      count += 1;
    }
  }
  // A probe that exited zero always ends its COPY blocks; a stream that
  // does not is damaged and its version cannot be trusted.
  return null;
}

/**
 * The emptying that precedes the archive's SQL, fed to psql inside the same
 * transaction: dropping the schemas outright removes every table the backup
 * does not contain. An overwrite via --clean only drops what the archive
 * itself lists, so restoring an older backup over a newer database leaves
 * the newer tables behind and the next start's migrations collide with them
 * (#569 review). The archive recreates the drizzle schema itself; public is
 * recreated here because pg_dump never emits it.
 */
export const PRE_RESTORE_SQL = [
  'DROP SCHEMA IF EXISTS public CASCADE;',
  'DROP SCHEMA IF EXISTS drizzle CASCADE;',
  'CREATE SCHEMA public;',
].join('\n');

/**
 * Written to psql when pg_restore dies mid-archive: it ends any COPY the
 * stream left open, then carries a statement that always errors, so psql's
 * single transaction rolls the emptying — and any partial archive — back
 * instead of committing whatever it happened to receive. The relation name
 * is deliberately one that cannot exist.
 *
 * The terminator comes first because `pg_restore --list` only reads the
 * archive's table of contents: a partly copied backup passes that check and
 * dies mid-COPY, and psql is then still reading COPY data — where this
 * string is data, not SQL. With the cut inside a COPY row's trailing text
 * column — the review's cuts landed in movies.backdrop_path, the column
 * migration 0035 added last, a position migration 0037 has since moved —
 * the half-sentinel merges into the partial row as a valid value,
 * psql ends the copy at the end of its input, and the half-restored database
 * commits behind the dead pg_restore's "the database is unchanged" (#569
 * review: backups cut at 55%, 65% and 75% each replaced a database holding
 * 50 movies and 1 series with a partial copy). Ending the copy first makes
 * the sentinel arrive as SQL at every cut position; the partial row it
 * terminates rolls back with everything else.
 */
export const ROLLBACK_SENTINEL_SQL = '\n\\.\nSELECT * FROM ci_pg_restore_failed_sentinel;\n';

/**
 * pg_restore's SQL-output invocation: the archive is the POSITIONAL
 * argument, `-f -` is its output, and --no-owner keeps a dump restored under
 * a different role working. Verified against PostgreSQL 18.7 with a real
 * dump (#569).
 */
export function pgRestoreSqlArgs(filePath: string): string[] {
  return ['--no-owner', '-f', '-', filePath];
}

/**
 * psql's invocation: one transaction, stopping at the first error. The
 * connection (host, user, password, TLS parameters) rides in the libpq
 * environment exactly like the pg_dump run (#568), so no password reaches
 * an argv — in either tool.
 */
export function psqlArgs(env: NodeJS.ProcessEnv): string[] {
  return ['--single-transaction', '-v', 'ON_ERROR_STOP=1', `--dbname=${env.PGDATABASE ?? ''}`];
}

/** One archive's application: both tools' exit codes (null: never started)
 * and their stderr, each labeled with its tool. */
export interface ApplyArchiveResult {
  psql: number | null;
  pgRestore: number | null;
  stderr: string;
}

/** Empties the target database and applies the archive in one transaction. */
export type ApplyArchive = (filePath: string, env: NodeJS.ProcessEnv) => Promise<ApplyArchiveResult>;

/**
 * The default apply: pg_restore streams the archive's SQL to its standard
 * output and psql feeds it — after the schema emptying — into one
 * transaction. The emptying and the archive share the rollback (#569
 * review): a failure halfway leaves the old data exactly where it was, and
 * a success leaves a database holding only what the backup holds.
 *
 * psql receives its COMMIT only after pg_restore exited zero: when
 * pg_restore dies first, the sentinel below — ending any COPY the stream
 * left open before the statement that always errors — makes psql error out,
 * and its single transaction rolls the emptying back — a stream that ends
 * early must never commit as a half-restored database.
 */
export const applyArchiveDefault: ApplyArchive = (filePath, env) =>
  new Promise((resolve) => {
    // Neither tool inherits stdin: a tool that probes it — libpq does when
    // it settles its credentials — would block forever on a pipe the parent
    // neither writes to nor closes (the first real restore hung exactly
    // there, #569). pg_restore reads nothing; psql's stdin is our pipe.
    const dumper = nodeSpawn('pg_restore', pgRestoreSqlArgs(filePath), {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const loader = nodeSpawn('psql', psqlArgs(env), { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const loaderStdin = loader.stdin;
    let dumperStderr = '';
    let loaderStderr = '';
    let dumperCode: number | null = null;
    dumper.stderr?.setEncoding('utf8');
    loader.stderr?.setEncoding('utf8');
    dumper.stderr?.on('data', (chunk: string) => {
      dumperStderr += chunk;
    });
    loader.stderr?.on('data', (chunk: string) => {
      loaderStderr += chunk;
    });
    // psql may exit on its own before the stream ends (an error mid-archive
    // with ON_ERROR_STOP): writes to its closed stdin must not crash the
    // command with an unhandled EPIPE.
    loaderStdin?.on('error', () => undefined);
    dumper.stdout?.on('error', () => undefined);
    dumper.on('error', () => undefined);
    loader.on('error', () => undefined);
    // The emptying goes into psql first: this write is queued into its
    // stdin before pg_restore's output can be piped behind it, so the
    // schemas are always dropped before the archive's SQL lands — both in
    // the one transaction psql runs (#569 review).
    loaderStdin?.write(PRE_RESTORE_SQL);
    if (loaderStdin !== null && dumper.stdout !== null) {
      dumper.stdout.pipe(loaderStdin, { end: false });
    }
    dumper.on('close', (code) => {
      dumperCode = code;
      if (code !== 0) {
        loaderStdin?.write(ROLLBACK_SENTINEL_SQL);
      }
      loaderStdin?.end();
    });
    loader.on('close', (code) => {
      const parts = [
        dumperStderr.trim() === '' ? '' : `pg_restore: ${dumperStderr.trim()}`,
        loaderStderr.trim() === '' ? '' : `psql: ${loaderStderr.trim()}`,
      ].filter((part) => part !== '');
      resolve({ psql: code, pgRestore: dumperCode, stderr: parts.join('\n') });
    });
  });

const CONNECTED_SQL =
  'SELECT count(*)::int AS count FROM pg_stat_activity ' +
  "WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'";

const NON_EMPTY_SQL =
  "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')";

const MIGRATION_COUNT_SQL = 'SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations';

/**
 * The places a credential is stored encrypted (#569): indexer API keys and
 * download-client passwords. Queried one table
 * at a time so a dump older than one of them simply contributes nothing.
 */
const CREDENTIAL_QUERIES = [
  'SELECT api_key AS secret FROM indexers WHERE api_key IS NOT NULL',
  'SELECT password AS secret FROM download_clients WHERE password IS NOT NULL',
  // The password of the mail server (#442).
  `SELECT value->>'password' AS secret FROM settings WHERE key = '${EMAIL_SETTINGS_KEY}'`,
];

function countOf(rows: Array<Record<string, unknown>>): number {
  return Number(rows[0]?.['count'] ?? 0);
}

/** The refusal both probe failures share: the version could not be read. */
function schemaVersionUnreadable(toolStderr?: string): RestoreError {
  return new RestoreError(
    'restore_schema_version_unreadable',
    "the backup's schema version could not be read from the archive — the file is damaged or not a Mediarr backup",
    false,
    toolStderr,
  );
}

export async function runRestore(deps: RestoreDeps): Promise<RestoreSummary> {
  const spawn = deps.toolSpawn ?? spawnTool;
  const report = deps.report ?? (() => undefined);
  // The password reaches the restore tools through the environment only —
  // never an argv, so it cannot appear in the process list (#569).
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

  // The archive is its own version evidence: the migration journal's row
  // count inside the dump. A manifest never survives a download, but the
  // archive always travels with its journal (#569 review). A backup from a
  // newer Mediarr — or one whose version cannot be read — is refused before
  // anything is touched, the database unchanged.
  const probed = await spawn('pg_restore', migrationProbeArgs(filePath), env);
  if (probed.code === null) {
    throw new RestoreError(
      'pg_restore_missing',
      'the restore tools did not start — the server image must ship the Postgres 18 client',
      false,
    );
  }
  if (probed.code !== 0) {
    throw schemaVersionUnreadable(probed.stderr);
  }
  const backupSchemaVersion = countMigrationRows(probed.stdout);
  if (backupSchemaVersion === null) {
    throw schemaVersionUnreadable();
  }
  if (backupSchemaVersion > deps.currentSchemaVersion) {
    throw new RestoreError(
      'restore_schema_too_new',
      `the backup carries schema v${backupSchemaVersion} but this Mediarr carries v${deps.currentSchemaVersion} — run the newer Mediarr first, then restore`,
      false,
    );
  }
  if (backupSchemaVersion < deps.currentSchemaVersion) {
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

  // The emptying and the archive share one transaction (#569 review): a
  // failure halfway rolls both back and the old data stays in place; a
  // success leaves the database holding only what the backup holds.
  const apply = deps.applyArchive ?? applyArchiveDefault;
  const applied = await apply(filePath, env);
  if (applied.psql === null) {
    throw new RestoreError(
      'pg_restore_missing',
      'the restore tools did not start — the server image must ship the Postgres 18 client',
      false,
    );
  }
  if (applied.psql !== 0 || applied.pgRestore !== 0) {
    // The single transaction aborted: the emptying and every statement
    // rolled back — whatever was there before is exactly what is there now.
    throw new RestoreError(
      'restore_failed',
      'the restore ran into errors — the single transaction, the schema emptying included, rolled back and the database is unchanged',
      false,
      applied.stderr,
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