import { spawn as nodeSpawn } from 'node:child_process';
import { createReadStream, type ReadStream, type Stats } from 'node:fs';
import {
  access,
  chmod,
  constants,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { BACKUP_DTO, type BackupDto, type BackupOrigin } from '@mediarr/shared';
import type { MediarrDb } from '@mediarr/db';
import type { Logger } from '../lib/logger.js';

/**
 * The backup engine (#568): `pg_dump` runs as a background job into the
 * backup directory, writes to a `.partial` name, and renames only after the
 * dump exited zero AND `pg_restore --list` parsed the archive — and only
 * after the sidecar manifest (version stamps, size, time) is on disk. The
 * manifest is written before the final rename, so a file with its final
 * name is always complete: the startup sweep removes only unfinished dumps
 * and manifests whose dump is gone, and never a good backup — including one
 * copied back from another machine for a restore (#569), which is listed by
 * its file alone until a new dump replaces it.
 *
 * The database password travels to `pg_dump` through libpq environment
 * variables, never argv, so it cannot appear in the process list; TLS
 * settings in the database URL ride along the same way, so a configured
 * `sslmode` is never silently downgraded to libpq's default. Upstream
 * stderr is classified into static codes and reasons; its own text is never
 * logged or returned.
 *
 * Every injectable (`toolSpawn`, `fetchVersions`, `now`) exists so the
 * security-relevant paths are testable without a database or a pg_dump.
 */

/** Server-generated backup names: a UTC stamp and nothing else (#568). The
 * sweep tells the three names a backup can carry — finished dump, unfinished
 * dump, manifest — by that same stamp; the stamp is a frozen contract with
 * backups already on disk, and the sweep tests pin all three patterns. */
export const BACKUP_NAME_PATTERN = /^backup-\d{8}T\d{6}Z\.dump$/;
const PARTIAL_NAME_PATTERN = /^backup-\d{8}T\d{6}Z\.dump\.partial$/;
const MANIFEST_NAME_PATTERN = /^backup-\d{8}T\d{6}Z\.json$/;
const PARTIAL_SUFFIX = '.partial';
const FILE_MODE = 0o600;

/** A static failure the API maps to a status code and reason code. */
export class BackupError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'BackupError';
  }
}

export interface ToolSpawnResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type ToolSpawn = (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) => Promise<ToolSpawnResult>;

/** The default tool runner: a real child process with collected stdio. */
export const spawnTool: ToolSpawn = (command, args, env) =>
  new Promise((resolve) => {
    // The child's stdin is /dev/null, never an inherited pipe: a tool that
    // probes stdin — libpq does when it settles its credentials — would
    // otherwise block forever on a pipe the parent neither writes to nor
    // closes, and the parent waits for the tool to exit (#569: the first
    // real restore hung exactly there).
    const child = nodeSpawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', () => resolve({ code: null, stdout, stderr: 'spawn failed' }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });

export interface BackupVersions {
  schemaVersion: number;
  postgresVersion: string;
}

export interface BackupServiceDeps {
  /** The mounted backup volume's directory (BACKUP_DIR, #568). */
  backupDir: string;
  /** The server's own database URL; parsed into libpq environment variables. */
  databaseUrl: string;
  mediarrVersion: string;
  logger: Pick<Logger, 'warn'>;
  db?: MediarrDb;
  toolSpawn?: ToolSpawn;
  fetchVersions?: () => Promise<BackupVersions>;
  now?: () => Date;
}

export interface BackupService {
  /** Throws backup_storage_unavailable unless the directory is writable. */
  assertStorageWritable(): Promise<void>;
  /** What a backup made now would be stamped with (#571). */
  currentVersions(): Promise<{ schemaVersion: number; mediarrVersion: string }>;
  /** True while a dump runs in this process (#568: the status API reports it). */
  isRunning(): boolean;
  /**
   * Static warnings about the backup directory itself (#568): a directory
   * baked into the image is always writable, so an install without the
   * backups volume keeps its dumps inside the container and loses them at
   * the next upgrade — the API returns these as warnings #571 can show.
   */
  storageWarnings(): Promise<string[]>;
  /**
   * Runs one backup to completion; throws BackupError with a static code.
   * The origin (#570) is stamped into the manifest — retention counts and
   * removes 'scheduled' backups by it; it defaults to 'manual'.
   */
  create(origin?: BackupOrigin): Promise<BackupDto>;
  /**
   * Every backup newest first: the ones with a manifest, plus manifest-less
   * dumps listed by their file alone (#569 restores). Throws when the
   * directory is unreadable.
   */
  list(): Promise<BackupDto[]>;
  /**
   * Removes unfinished dumps (`.partial`) and manifests whose dump is gone
   * (#568 acceptance). A dump with its final name is always complete — the
   * manifest is written before the rename — so it is never removed, and no
   * other file in the directory is touched.
   */
  cleanupPartials(): Promise<number>;
  /**
   * A readable stream of a backup's dump plus its record; throws when the
   * dump is absent. A manifest-less dump streams by its file alone. The
   * service owns every file access, so a route handler never touches a path
   * (#568 acceptance: a request name cannot leave the folder).
   */
  openDownload(name: string): Promise<{ stream: ReadStream; record: BackupDto }>;
  /** Removes the dump and its manifest; throws when absent. */
  remove(name: string): Promise<boolean>;
}

function manifestNameFor(name: string): string {
  return `${name.slice(0, -'.dump'.length)}.json`;
}

/**
 * The record a manifest-less dump gets: its file attests nothing but its
 * size and modification time, so the versions stay unknown (#569 restores).
 */
function fileOnlyRecord(name: string, stats: Stats): BackupDto {
  return {
    name,
    createdAt: stats.mtime.toISOString(),
    sizeBytes: stats.size,
    mediarrVersion: null,
    schemaVersion: null,
    postgresVersion: null,
  };
}

/**
 * libpq reads its connection settings from the environment, and the URL
 * query is the only place an operator can put them: dropping them would
 * silently downgrade TLS to libpq's default (`prefer` neither checks the
 * certificate nor guarantees encryption). The configured connection is the
 * one `pg_dump` must use, so the SSL parameters ride along as they are.
 */
const SSL_QUERY_PARAMETERS: ReadonlyArray<readonly [parameter: string, variable: string]> = [
  ['sslmode', 'PGSSLMODE'],
  ['sslrootcert', 'PGSSLROOTCERT'],
  ['sslcert', 'PGSSLCERT'],
  ['sslkey', 'PGSSLKEY'],
];

/**
 * The libpq environment a pg_dump or pg_restore run needs — the password
 * never goes in argv. The restore command (#569) shares it so both tools
 * connect the same way: through the environment, TLS parameters included.
 */
export function libpqEnv(databaseUrl: string): NodeJS.ProcessEnv {
  const url = new URL(databaseUrl);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    // A database name may be percent-encoded in the URL like credentials are.
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
  };
  if (url.password !== '') {
    env.PGPASSWORD = decodeURIComponent(url.password);
  }
  for (const [parameter, variable] of SSL_QUERY_PARAMETERS) {
    const value = url.searchParams.get(parameter);
    if (value !== null && value !== '') {
      env[variable] = value; // eslint-disable-line security/detect-object-injection -- variable comes from the fixed SSL_QUERY_PARAMETERS table, never from input
    }
  }
  return env;
}

/** The major version of "18.7" or pg_dump's "pg_dump (PostgreSQL) 18.7". */
function majorOf(version: string): number | null {
  const match = /(\d+)/.exec(version);
  return match === null ? null : Number(match[1]);
}

/** What pg_dump and libpq say, in the order to look for it: a refused sign-in
 * is reported as a failed connection too. */
const DUMP_FAILURE_REASONS: ReadonlyArray<readonly [pattern: RegExp, reason: string]> = [
  [/authentication failed|no password supplied|no pg_hba\.conf entry/i, 'sign_in_refused'],
  [/permission denied/i, 'permission_denied'],
  [/server version mismatch/i, 'server_version_mismatch'],
  [/could not (connect|translate host name)|connection to server/i, 'connection_failed'],
];

/** Why a tool failed, as a static word for the log: stderr itself can hold
 * names and addresses, so it never gets there. */
function dumpFailureReason({ code, stderr }: ToolSpawnResult): string {
  // Ended by a signal, such as the kernel's when memory runs out.
  if (code === null) return 'killed';
  return DUMP_FAILURE_REASONS.find(([pattern]) => pattern.test(stderr))?.[1] ?? 'unrecognized';
}

function stampOf(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
}

export function createBackupService(deps: BackupServiceDeps): BackupService {
  const spawn: ToolSpawn = deps.toolSpawn ?? spawnTool;
  const now = deps.now ?? (() => new Date());
  let inProgress = false;

  /** The postgres-js driver hands raw query rows back as an array or under
   * `.rows` depending on version; normalize before reading either. */
  function rowsOf(result: unknown): Array<Record<string, unknown>> {
    if (Array.isArray(result)) {
      return result as Array<Record<string, unknown>>;
    }
    const nested = (result as { rows?: unknown } | null)?.rows;
    return Array.isArray(nested) ? (nested as Array<Record<string, unknown>>) : [];
  }

  const defaultFetchVersions = async (): Promise<BackupVersions> => {
    if (deps.db === undefined) {
      throw new BackupError(503, 'backup_storage_unavailable');
    }
    const postgres = rowsOf(
      await deps.db.execute(sql`SELECT current_setting('server_version') AS version`),
    );
    // Drizzle Kit's own migrations table (drizzle.__drizzle_migrations);
    // one row per applied migration.
    const applied = rowsOf(
      await deps.db.execute(sql`SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`),
    );
    return {
      schemaVersion: Number(applied[0]?.['count'] ?? 0),
      postgresVersion: String(postgres[0]?.['version'] ?? 'unknown'),
    };
  };
  const fetchVersions = deps.fetchVersions ?? defaultFetchVersions;

  /** The settings page sends the admin to the log for the reason (#571). */
  function logToolFailure(tool: 'pg_dump' | 'pg_restore', result: ToolSpawnResult): void {
    deps.logger.warn(
      {
        code: 'pg_dump_failed',
        tool,
        reason: dumpFailureReason(result),
        exitCode: result.code,
      },
      tool === 'pg_dump' ? 'The database dump failed' : 'The finished dump could not be read back',
    );
  }

  async function assertStorageWritable(): Promise<void> {
    try {
      await access(deps.backupDir, constants.W_OK);
    } catch {
      throw new BackupError(503, 'backup_storage_unavailable');
    }
  }

  async function readManifest(name: string): Promise<BackupDto | null> {
    try {
      const raw = await readFile(path.join(deps.backupDir, manifestNameFor(name)), 'utf8'); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; names match BACKUP_NAME_PATTERN
      const parsed = BACKUP_DTO.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /**
   * The stats of a dump file, or null when it is gone or cannot be stat'ed.
   * The list and the download both fall back to the file alone for a dump
   * whose manifest never landed (#569 restores); the sweep uses it to tell
   * a manifest whose dump is gone from one that still has its backup.
   */
  async function statDump(name: string): Promise<Stats | null> {
    try {
      return await stat(path.join(deps.backupDir, name)); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; names match the backup stamp patterns
    } catch {
      return null;
    }
  }

  return {
    assertStorageWritable,

    isRunning: () => inProgress,

    async currentVersions() {
      const { schemaVersion } = await fetchVersions();
      return { schemaVersion, mediarrVersion: deps.mediarrVersion };
    },

    async storageWarnings(): Promise<string[]> {
      try {
        await access(deps.backupDir, constants.W_OK);
      } catch {
        return ['backup_storage_unavailable'];
      }
      // A mount point sits on a different device than its parent (#568
      // review): a directory baked into the image shares its device with the
      // parent, so an install without the backups volume would keep its
      // dumps inside the container and lose them at the next upgrade — and
      // nothing else in Mediarr would say so.
      try {
        const [dir, parent] = await Promise.all([
          stat(deps.backupDir), // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory
          stat(path.dirname(deps.backupDir)), // eslint-disable-line security/detect-non-literal-fs-filename -- the parent of the configured backup directory
        ]);
        return dir.dev === parent.dev ? ['backup_dir_not_mounted'] : [];
      } catch {
        // The parent cannot be stat'ed: say nothing rather than warn falsely.
        return [];
      }
    },

    async create(origin: BackupOrigin = 'manual'): Promise<BackupDto> {
      if (inProgress) {
        throw new BackupError(409, 'backup_in_progress');
      }
      inProgress = true;
      try {
        await assertStorageWritable();
        const versions = await fetchVersions();
        const clientVersion = await spawn('pg_dump', ['--version'], libpqEnv(deps.databaseUrl));
        // A tool that never started is not a version problem: a pg_dump
        // missing from PATH would otherwise be reported as
        // server_version_mismatch and send the admin looking at the server.
        if (clientVersion.code === null) {
          throw new BackupError(503, 'pg_dump_missing');
        }
        const clientMajor = clientVersion.code === 0 ? majorOf(clientVersion.stdout) : null;
        const serverMajor = majorOf(versions.postgresVersion);
        // pg_dump refuses a server newer than itself; say so clearly instead
        // of letting the dump fail mid-way (#568 acceptance).
        if (clientMajor === null || serverMajor === null || serverMajor > clientMajor) {
          throw new BackupError(503, 'server_version_mismatch');
        }

        const name = `backup-${stampOf(now())}.dump`;
        const partial = path.join(deps.backupDir, name + PARTIAL_SUFFIX);
        const finalPath = path.join(deps.backupDir, name);
        const manifestPath = path.join(deps.backupDir, manifestNameFor(name));
        // Created up front so the dump is private while it is being written:
        // pg_dump keeps the mode of a file that already exists.
        await writeFile(partial, '', { mode: FILE_MODE }); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; server-generated name
        const dumped = await spawn(
          'pg_dump',
          // The partial path is absolute: pg_dump resolves --file against its
          // own cwd, which is the server's, not the backup directory's.
          ['--format=custom', '--no-password', `--file=${partial}`],
          libpqEnv(deps.databaseUrl),
        );
        if (dumped.code !== 0) {
          await unlink(partial).catch(() => undefined); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; server-generated name
          if (dumped.stderr.includes('No space left on device')) {
            throw new BackupError(502, 'disk_full');
          }
          logToolFailure('pg_dump', dumped);
          throw new BackupError(502, 'pg_dump_failed');
        }
        // Exit code zero says pg_dump ran, not that the archive is intact: a
        // truncated or empty file would list as a good backup. pg_restore
        // ships with the same package, and --list parses the archive without
        // touching the server (#568: "complete and checked").
        const checked = await spawn('pg_restore', ['--list', partial], libpqEnv(deps.databaseUrl));
        if (checked.code !== 0) {
          await unlink(partial).catch(() => undefined); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; server-generated name
          logToolFailure('pg_restore', checked);
          throw new BackupError(502, 'pg_dump_failed');
        }
        try {
          const record: BackupDto = {
            name,
            createdAt: now().toISOString(),
            sizeBytes: (await stat(partial)).size, // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; server-generated name
            mediarrVersion: deps.mediarrVersion,
            schemaVersion: versions.schemaVersion,
            postgresVersion: versions.postgresVersion,
            // Retention removes scheduled backups by this stamp (#570); a
            // manifest from before #570 carries none and is never removed.
            origin,
          };
          // The manifest is written BEFORE the dump gets its final name: a
          // file with its final name is then always complete, so the startup
          // sweep never has to remove a good backup — and a crash in between
          // leaves a manifest whose dump is gone, which the sweep does remove.
          await writeFile(manifestPath, JSON.stringify(record), { mode: FILE_MODE }); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; server-generated name
          await rename(partial, finalPath); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; server-generated name
          // pg_dump creates its output under the process umask; the backup
          // directory is the owner's alone (#568 acceptance).
          await chmod(finalPath, FILE_MODE); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; server-generated name
          return record;
        } catch (error) {
          // The dump may already carry its final name: remove every trace, or
          // a full disk keeps a dump that no list shows until a restart.
          for (const leftover of [partial, finalPath, manifestPath]) {
            await unlink(leftover).catch(() => undefined); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; server-generated name
          }
          if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
            throw new BackupError(502, 'disk_full');
          }
          throw error;
        }
      } finally {
        inProgress = false;
      }
    },

    async list(): Promise<BackupDto[]> {
      const records: BackupDto[] = [];
      let entries: string[];
      try {
        entries = await readdir(deps.backupDir); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory
      } catch {
        // An empty list would read as "no backups yet" (#568 acceptance).
        throw new BackupError(503, 'backup_storage_unavailable');
      }
      for (const entry of entries) {
        if (!BACKUP_NAME_PATTERN.test(entry)) {
          continue;
        }
        const record = await readManifest(entry);
        if (record !== null) {
          records.push(record);
          continue;
        }
        // A dump without a usable manifest is still a backup: that is exactly
        // what a restore copied back from another machine looks like (#569).
        // List it by its file alone — size and the file's own time, versions
        // unknown — instead of hiding it (#568 review).
        const stats = await statDump(entry);
        if (stats !== null) {
          records.push(fileOnlyRecord(entry, stats));
        }
      }
      return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async cleanupPartials(): Promise<number> {
      let entries: string[];
      try {
        entries = await readdir(deps.backupDir); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory
      } catch {
        return 0;
      }
      let removed = 0;
      for (const entry of entries) {
        // Only two kinds of leftovers (#568 review): a dump that never got
        // its final name, and a manifest whose dump is gone. A dump WITH its
        // final name is always complete — the manifest is written before the
        // rename — so the sweep never removes a good backup, including one
        // copied back for a restore (#569), and never touches any other file
        // in the directory, whatever it is named.
        const unfinishedDump = PARTIAL_NAME_PATTERN.test(entry);
        const orphanManifest =
          MANIFEST_NAME_PATTERN.test(entry) &&
          (await statDump(entry.slice(0, -'.json'.length) + '.dump')) === null;
        if (!unfinishedDump && !orphanManifest) {
          continue;
        }
        try {
          await unlink(path.join(deps.backupDir, entry)); // eslint-disable-line security/detect-non-literal-fs-filename -- entries come from the directory listing just read
          removed += 1;
        } catch {
          deps.logger.warn({ code: 'cleanup_failed' }, 'Backup cleanup failed');
        }
      }
      return removed;
    },

    async openDownload(name: string): Promise<{ stream: ReadStream; record: BackupDto }> {
      if (!BACKUP_NAME_PATTERN.test(name)) {
        throw new BackupError(400, 'invalid_name');
      }
      const stats = await statDump(name);
      if (stats === null) {
        throw new BackupError(404, 'no_such_backup');
      }
      // A manifest-less dump is listed (#568 review), so it is downloadable
      // too: its file alone attests the size the download headers carry.
      const record = (await readManifest(name)) ?? fileOnlyRecord(name, stats);
      // Opening the stream here — not in the route handler — keeps every
      // file access inside the service, where the name validation lives.
      const stream = createReadStream(path.join(deps.backupDir, name)); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; names match BACKUP_NAME_PATTERN
      return { stream, record };
    },

    async remove(name: string): Promise<boolean> {
      if (!BACKUP_NAME_PATTERN.test(name)) {
        throw new BackupError(400, 'invalid_name');
      }
      const filePath = path.join(deps.backupDir, name);
      try {
        await stat(filePath); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; names match BACKUP_NAME_PATTERN
      } catch {
        throw new BackupError(404, 'no_such_backup');
      }
      await unlink(filePath); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; names match BACKUP_NAME_PATTERN
      await unlink(path.join(deps.backupDir, manifestNameFor(name))).catch(() => undefined); // eslint-disable-line security/detect-non-literal-fs-filename -- configured backup directory; names match BACKUP_NAME_PATTERN
      return true;
    },
  };
}