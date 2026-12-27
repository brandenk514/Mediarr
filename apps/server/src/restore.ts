import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { MIGRATIONS_FOLDER } from '@mediarr/db';
import { connectionOptionsFromUrl, createQueue, QUEUE_NAMES } from '@mediarr/queue';
import { Redis } from 'ioredis';
import { ConfigValidationError, loadConfig } from './config.js';
import { SERVER_VERSION } from './version.js';
import { RestoreError, runRestore, type RestoreRedis } from './backups/restore.js';

/**
 * The restore command (#569): the CLI half of backups/restore.ts, run from
 * the server image while the server is stopped —
 *
 *   docker compose run --rm server node apps/server/dist/restore.js <name>
 *
 * like every other command here it reads its connection from the
 * environment (loadConfig), so the database password never appears in an
 * argv or a log line. The database check runs on a single dedicated
 * connection: the pg_stat_activity guard excludes its own backend by pid,
 * which is only sound when no second connection of its own can exist.
 */

const USAGE = [
  'Usage: node apps/server/dist/restore.js <backup-name> [--yes]',
  '',
  'Restores one of the custom-format backups in BACKUP_DIR (#568) into the',
  'database named by DATABASE_URL. Run it while the server is stopped:',
  '',
  '  docker compose run --rm server node apps/server/dist/restore.js <backup-name>',
  '',
  '  <backup-name>  a backup-<stamp>.dump name, as GET /api/v1/backups lists it',
  '  --yes          confirm replacing a non-empty database without being asked',
  '',
  'The command refuses a damaged archive, a backup from a newer schema (the',
  'version is read from the archive itself, so a backup without its manifest',
  'is checked all the same), and a database with live connections; it asks',
  'before replacing a non-empty one. The restore empties the database and',
  'applies the backup in one transaction — tables the backup does not contain',
  'are removed, and a failure halfway leaves the old data in place.',
  'Afterwards Redis sessions and queued jobs are cleared, so everyone signs',
  'in again.',
].join('\n');

export interface RestoreArgs {
  name: string | null;
  yes: boolean;
  help: boolean;
  /** A static usage problem; the CLI prints it and the usage text. */
  error: string | null;
}

export function parseRestoreArgs(argv: readonly string[]): RestoreArgs {
  const args: RestoreArgs = { name: null, yes: false, help: false, error: null };
  for (const arg of argv) {
    if (arg === '--yes') {
      args.yes = true;
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else if (arg.startsWith('-')) {
      args.error = `unknown option: ${arg}`;
    } else if (args.name === null) {
      args.name = arg;
    } else {
      args.error = 'only one backup name is accepted';
    }
  }
  return args;
}

/**
 * The migration count this installation carries: the drizzle journal's
 * entry count, the same list the migrator walks at startup. A backup whose
 * archive carries more migration rows than this is from a newer Mediarr and
 * is refused (#569). The count is read from the dump itself, so a backup
 * without its manifest — the usual shape of a downloaded one — is checked
 * all the same (#569 review).
 */
export function journalMigrationCount(): number {
  const journal = JSON.parse(
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- reads this installation's own migration journal
    readFileSync(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries?: unknown };
  if (!Array.isArray(journal.entries)) {
    throw new Error('the migration journal carries no entries');
  }
  return journal.entries.length;
}

function chunk<T>(items: T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    groups.push(items.slice(index, index + size));
  }
  return groups;
}

/**
 * The Redis half of the flush: sessions are gathered with SCAN (never KEYS,
 * which would block the server for a list this size) and removed with UNLINK
 * in bounded batches; the queue is emptied with BullMQ's obliterate, which
 * takes waiting, delayed and scheduled jobs with it — and, with force, the
 * jobs that were RUNNING when the server stopped too: obliterate refuses
 * those by default, and stopping the server mid-job leaves one behind, which
 * would end the command with redis_flush_failed after the database was
 * already replaced (#569 review). The server is stopped for the restore, so
 * force is right. A Redis that is not up must surface as a failure, not a
 * hang: offline commands are refused and retries are off, and the obliterate
 * is time-boxed anyway because BullMQ owns its own connection options.
 */
function createCliRedis(redisUrl: string): { ops: RestoreRedis; close: () => Promise<void> } {
  const redis = new Redis(redisUrl, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  });
  // Command promises carry every failure; a bare 'error' event must not
  // crash the process before the catch reports it.
  redis.on('error', () => undefined);
  const queues = QUEUE_NAMES.map((name) =>
    createQueue(connectionOptionsFromUrl(redisUrl), name),
  );
  return {
    ops: {
      async listKeys(pattern: string): Promise<string[]> {
        const found: string[] = [];
        for await (const keys of redis.scanStream({ match: pattern, count: 1000 })) {
          found.push(...(keys as string[]));
        }
        return found;
      },
      async removeKeys(keys: string[]): Promise<void> {
        for (const group of chunk(keys, 500)) {
          await redis.unlink(...group);
        }
      },
      async clearQueue(): Promise<void> {
        await Promise.race([
          Promise.all(queues.map((queue) => queue.obliterate({ force: true }))),
          new Promise<never>((_resolve, reject) => {
            setTimeout(() => reject(new Error('the queue did not clear within 15s')), 15_000).unref();
          }),
        ]);
      },
    },
    close: async () => {
      await Promise.all(queues.map((queue) => queue.close().catch(() => undefined)));
      await redis.quit().catch(() => undefined);
      redis.disconnect();
    },
  };
}

function confirmOnStdin(prompt: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    // Nobody can ask: the command says so and points at --yes.
    return Promise.resolve(false);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(prompt, (answer) => {
      const normalized = answer.trim().toLowerCase();
      resolve(normalized === 'yes' || normalized === 'restore');
      rl.close();
    });
  });
}

export async function runRestoreCli(argv: readonly string[]): Promise<number> {
  const args = parseRestoreArgs(argv);
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (args.error !== null || args.name === null) {
    console.error(args.error ?? 'a backup name is required');
    console.error(USAGE);
    return 1;
  }

  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigValidationError) {
      // The validation lines are hand-written constants — never the invalid
      // values, so no secret-shaped env content reaches the output (#288).
      for (const problem of error.problems) {
        console.error(problem);
      }
      return 1;
    }
    throw error;
  }

  let currentSchemaVersion: number;
  try {
    currentSchemaVersion = journalMigrationCount();
  } catch {
    console.error('the migration journal is unreadable — this installation is damaged');
    return 1;
  }

  console.log(`Mediarr restore — v${SERVER_VERSION}, restoring ${args.name}`);

  // One connection, for the whole run: the pg_stat_activity guard excludes
  // its own backend by pid, which is only sound with no second connection.
  const client = postgres(config.databaseUrl, { max: 1 });
  const { ops: redis, close: closeRedis } = createCliRedis(config.redisUrl);
  try {
    const summary = await runRestore({
      backupName: args.name,
      backupDir: config.backupDir,
      databaseUrl: config.databaseUrl,
      currentSchemaVersion,
      credentialKey: config.credentialKey,
      redis,
      query: async (statement) =>
        (await client.unsafe(statement)) as Array<Record<string, unknown>>,
      yes: args.yes,
      confirm: confirmOnStdin,
      report: (line) => console.log(line),
    });
    console.log(`the database is restored from ${summary.name}`);
    if (summary.migrationsAfter === null) {
      console.log('warning: the migration journal could not be read back from the restored database');
    } else if (summary.migrationsAfter < currentSchemaVersion) {
      console.log(
        `the database is at schema v${summary.migrationsAfter} — pending migrations apply at the next server start`,
      );
    } else {
      console.log(`the database is at schema v${summary.migrationsAfter}`);
    }
    console.log(
      `Redis cleared: ${summary.sessionsRemoved} session(s) removed, the job queue emptied`,
    );
    if (summary.credentials !== null) {
      const { total, failed } = summary.credentials;
      if (failed === 0) {
        console.log(`stored credentials: ${total} of ${total} decryptable with the current CREDENTIAL_KEY`);
      } else {
        console.log(
          `stored credentials: ${total - failed} of ${total} decryptable with the current CREDENTIAL_KEY — the key does not match the backup, so re-enter the rest in Settings`,
        );
      }
    }
    return 0;
  } catch (error) {
    if (error instanceof RestoreError) {
      console.error(`restore failed: ${error.code}`);
      console.error(error.detail);
      if (error.toolStderr !== undefined && error.toolStderr.trim() !== '') {
        // The tools' own words, indented and each labeled with its tool:
        // the connection rides in the libpq environment, so no password can
        // be in their stderr — an operator diagnosing a refused restore
        // needs them.
        console.error('the restore tools said:');
        for (const line of error.toolStderr.trimEnd().split('\n')) {
          console.error(`  ${line}`);
        }
      }
      console.error(
        error.databaseChanged
          ? 'the database was replaced but the command did not finish — read the lines above before starting the server'
          : 'the database is unchanged',
      );
      return 1;
    }
    console.error('restore failed unexpectedly');
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    await closeRedis();
    await client.end({ timeout: 1000 }).catch(() => undefined);
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const exitCode = await runRestoreCli(process.argv.slice(2));
  process.exitCode = exitCode;
  // Safety net: a socket that refuses to close must not hang the command.
  // The timer is unref'ed, so a clean run exits on its own and never
  // reaches it — and nothing is truncated, because the normal path never
  // calls process.exit.
  setTimeout(() => process.exit(exitCode), 5_000).unref();
}