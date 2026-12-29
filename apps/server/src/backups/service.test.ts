import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import { BACKUP_DTO } from '@mediarr/shared';
import { BackupError, createBackupService, type ToolSpawn } from './service.js';

const DIRS: string[] = [];

async function backupDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mediarr-backups-'));
  DIRS.push(dir);
  return dir;
}

afterAll(async () => {
  await Promise.all(DIRS.map((dir) => rm(dir, { recursive: true, force: true })));
});

const NOW = new Date('2026-12-26T16:30:00.000Z');
const NAME = 'backup-20261226T163000Z.dump';
const DUMP_BYTES = Buffer.from('custom-format-dump');

interface SpawnCall {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/** A pg_dump/pg_restore stand-in: --version answers, a dump writes real bytes,
 * --list accepts whatever was written unless told to fail. */
function fakeSpawn(
  overrides: Partial<{
    dumpCode: number | null;
    dumpStderr: string;
    dumpWrites: boolean;
    restoreCode: number;
  }> = {},
): {
  spawn: ToolSpawn;
  calls: SpawnCall[];
} {
  const calls: SpawnCall[] = [];
  const spawn: ToolSpawn = async (command, args, env) => {
    calls.push({ command, args, env });
    if (args[0] === '--version') {
      return { code: 0, stdout: 'pg_dump (PostgreSQL) 18.7', stderr: '' };
    }
    if (args[0] === '--list') {
      return { code: overrides.restoreCode ?? 0, stdout: '', stderr: '' };
    }
    const fileArg = args.find((arg) => arg.startsWith('--file='));
    if (fileArg !== undefined && (overrides.dumpWrites ?? true)) {
      await writeFile(fileArg.slice('--file='.length), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    }
    return {
      code: overrides.dumpCode === undefined ? 0 : overrides.dumpCode,
      stdout: '',
      stderr: overrides.dumpStderr ?? '',
    };
  };
  return { spawn, calls };
}

/** The pg_dump invocation that writes the dump (not the --version probe). */
function dumpCallOf(calls: SpawnCall[]): SpawnCall | undefined {
  return calls.find(
    (call) => call.command === 'pg_dump' && call.args.some((arg) => arg.startsWith('--file=')),
  );
}

function service(
  dir: string,
  spawn: ToolSpawn,
  extra: Partial<Parameters<typeof createBackupService>[0]> = {},
) {
  return createBackupService({
    backupDir: dir,
    databaseUrl: 'postgres://mediarr:s3cret@db:5432/mediarr',
    mediarrVersion: '0.10.0',
    logger: { warn: () => undefined },
    toolSpawn: spawn,
    fetchVersions: async () => ({ schemaVersion: 35, postgresVersion: '18.7' }),
    now: () => NOW,
    ...extra,
  });
}

describe('createBackupService.create (#568)', () => {
  it('dumps to a partial, renames, and writes a mode-600 manifest', async () => {
    const dir = await backupDir();
    const { spawn, calls } = fakeSpawn();
    const record = await service(dir, spawn).create();

    expect(record).toEqual({
      name: NAME,
      createdAt: NOW.toISOString(),
      sizeBytes: DUMP_BYTES.byteLength,
      mediarrVersion: '0.10.0',
      schemaVersion: 35,
      postgresVersion: '18.7',
      origin: 'manual',
    });
    expect(BACKUP_DTO.safeParse(record).success).toBe(true);
    const dump = await stat(path.join(dir, NAME)); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    expect(dump.size).toBe(DUMP_BYTES.byteLength);
    expect(dump.mode & 0o777).toBe(0o600);
    const manifest = JSON.parse(
      await readFile(path.join(dir, 'backup-20261226T163000Z.json'), 'utf8'), // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    );
    expect(manifest.name).toBe(NAME);
    const manifestStat = await stat(path.join(dir, 'backup-20261226T163000Z.json')); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    expect(manifestStat.mode & 0o777).toBe(0o600);
    expect((await readdir(dir)).sort()).toEqual([ // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
      'backup-20261226T163000Z.dump',
      'backup-20261226T163000Z.json',
    ]);
    // The dump runs against the absolute partial path, not the server cwd.
    expect(dumpCallOf(calls)?.args).toContain(`--file=${path.join(dir, NAME)}.partial`);
    // The archive is checked with pg_restore before anything gets its final
    // name: probe, dump, check — and the check reads the partial, not the
    // server (#568: "complete and checked").
    expect(calls.map((call) => call.command)).toEqual(['pg_dump', 'pg_dump', 'pg_restore']);
    expect(calls.at(-1)?.args).toEqual(['--list', `${path.join(dir, NAME)}.partial`]);
  });

  it('keeps the database password out of argv and in libpq env', async () => {
    const dir = await backupDir();
    const { spawn, calls } = fakeSpawn();
    await service(dir, spawn).create();

    const dumpCall = dumpCallOf(calls);
    expect(dumpCall?.command).toBe('pg_dump');
    expect(dumpCall?.args.join(' ')).not.toContain('s3cret');
    expect(dumpCall?.env.PGPASSWORD).toBe('s3cret');
    expect(dumpCall?.env.PGHOST).toBe('db');
    expect(dumpCall?.env.PGDATABASE).toBe('mediarr');
  });

  it('passes the TLS settings and a decoded database name to libpq', async () => {
    const dir = await backupDir();
    const { spawn, calls } = fakeSpawn();
    await service(dir, spawn, {
      databaseUrl:
        'postgres://mediarr:s3cret@db:5432/my%20db?sslmode=verify-full&sslrootcert=%2Fetc%2Fssl%2Fca.crt&sslcert=%2Fetc%2Fssl%2Fclient.crt&sslkey=%2Fetc%2Fssl%2Fclient.key',
    }).create();

    // Everything the URL carries must reach libpq: dropping the query would
    // silently downgrade TLS to libpq's default, and a percent-encoded
    // database name would reach pg_dump encoded (#568 review). Every row of
    // the mapping table is pinned — a dropped parameter is a silent downgrade.
    const dumpCall = dumpCallOf(calls);
    expect(dumpCall?.env.PGSSLMODE).toBe('verify-full');
    expect(dumpCall?.env.PGSSLROOTCERT).toBe('/etc/ssl/ca.crt');
    expect(dumpCall?.env.PGSSLCERT).toBe('/etc/ssl/client.crt');
    expect(dumpCall?.env.PGSSLKEY).toBe('/etc/ssl/client.key');
    expect(dumpCall?.env.PGDATABASE).toBe('my db');
    // The check runs with the same environment as the dump.
    expect(calls.at(-1)?.env.PGSSLMODE).toBe('verify-full');
  });

  it('reports a full disk and leaves nothing behind', async () => {
    const dir = await backupDir();
    const { spawn } = fakeSpawn({ dumpCode: 1, dumpStderr: 'pg_dump: error: could not write to output file: No space left on device' });

    await expect(service(dir, spawn).create()).rejects.toMatchObject({
      code: 'disk_full',
      status: 502,
    });
    expect(await readdir(dir)).toEqual([]); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
  });

  it('reports any other dump failure with a static code and no leftovers', async () => {
    const dir = await backupDir();
    const { spawn } = fakeSpawn({ dumpCode: 1, dumpStderr: 'pg_dump: error: connection failed' });

    await expect(service(dir, spawn).create()).rejects.toMatchObject({
      code: 'pg_dump_failed',
      status: 502,
    });
    expect(await readdir(dir)).toEqual([]); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
  });

  it.each([
    [
      1,
      'pg_dump: error: connection to server at "db", port 5432 failed: FATAL:  password authentication failed for user "mediarr"',
      'sign_in_refused',
    ],
    [
      1,
      'pg_dump: error: could not translate host name "db" to address: Name or service not known',
      'connection_failed',
    ],
    [1, 'pg_dump: error: query failed: ERROR:  permission denied for table users', 'permission_denied'],
    [1, 'pg_dump: error: something with s3cret in it', 'unrecognized'],
    [null, '', 'killed'],
  ])('logs why a dump failed, but never what the tool said (#571): %s %s', async (code, stderr, reason) => {
    const dir = await backupDir();
    const warn = vi.fn();
    const { spawn } = fakeSpawn({ dumpCode: code, dumpStderr: stderr });

    await expect(service(dir, spawn, { logger: { warn } }).create()).rejects.toMatchObject({
      code: 'pg_dump_failed',
    });
    // Exactly these fields: none may hold the tool's own words.
    expect(warn.mock.calls).toEqual([
      [{ code: 'pg_dump_failed', tool: 'pg_dump', reason, exitCode: code }, 'The database dump failed'],
    ]);
  });

  it('refuses a dump that exits zero but fails the archive check', async () => {
    const dir = await backupDir();
    // A pg_dump that writes nothing and exits zero is the review's case: the
    // 0-byte file would list as a good backup unless pg_restore --list has
    // the final say (#568: "complete and checked").
    const { spawn } = fakeSpawn({ dumpWrites: false, restoreCode: 1 });

    await expect(service(dir, spawn).create()).rejects.toMatchObject({
      code: 'pg_dump_failed',
      status: 502,
    });
    // Nothing is left behind: no partial, no dump, no manifest.
    expect(await readdir(dir)).toEqual([]); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
  });

  it('reports a pg_dump that cannot be started as pg_dump_missing', async () => {
    const dir = await backupDir();
    // spawnTool resolves a tool that never started with code null; reporting
    // that as server_version_mismatch would send the admin looking at the
    // server instead of at PATH (#568 review).
    const calls: SpawnCall[] = [];
    const svc = service(dir, async (command, args, env) => {
      calls.push({ command, args, env });
      return { code: null, stdout: '', stderr: 'spawn failed' };
    });

    await expect(svc.create()).rejects.toMatchObject({ code: 'pg_dump_missing', status: 503 });
    // Only the probe ran; no dump was attempted.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(['--version']);
  });

  it('removes the finished dump when its manifest cannot be written', async () => {
    const dir = await backupDir();
    // A directory in the manifest's place makes that write fail.
    await mkdir(path.join(dir, 'backup-20261226T163000Z.json')); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await expect(service(dir, fakeSpawn().spawn).create()).rejects.toThrow();
    expect(await readdir(dir)).toEqual(['backup-20261226T163000Z.json']); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
  });

  it('keeps the dump private while pg_dump is still writing it', async () => {
    const dir = await backupDir();
    const { spawn } = fakeSpawn();
    let mode: number | undefined;
    await service(dir, async (command, args, env) => {
      const result = await spawn(command, args, env);
      const file = args.find((arg) => arg.startsWith('--file='))?.slice('--file='.length);
      if (file !== undefined) {
        mode = (await stat(file)).mode & 0o777; // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
      }
      return result;
    }).create();
    expect(mode).toBe(0o600);
  });

  it('refuses a server newer than the client before dumping', async () => {
    const dir = await backupDir();
    const { spawn, calls } = fakeSpawn();
    const svc = service(dir, spawn, {
      fetchVersions: async () => ({ schemaVersion: 36, postgresVersion: '19.2' }),
    });

    await expect(svc.create()).rejects.toMatchObject({ code: 'server_version_mismatch' });
    // Only the --version probe ran; no dump was attempted.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(['--version']);
  });

  it('reports a missing or unwritable backup directory', async () => {
    const dir = await backupDir();
    await rm(dir, { recursive: true, force: true });
    const { spawn, calls } = fakeSpawn();

    await expect(service(dir, spawn).create()).rejects.toMatchObject({
      code: 'backup_storage_unavailable',
      status: 503,
    });
    expect(calls).toHaveLength(0);
  });

  it('warns that the backup directory is not a mount point', async () => {
    const dir = await backupDir();
    const svc = service(dir, fakeSpawn().spawn);
    // A throwaway temp directory is never a mount of its own, and the check
    // is the reviewer's: a mount point sits on a different device than its
    // parent. An install whose BACKUP_DIR is a directory baked into the
    // image would keep its backups inside the container (#568 review; #571
    // shows the warning).
    expect(await svc.storageWarnings()).toEqual(['backup_dir_not_mounted']);
  });

  it('reports missing backup storage as a warning', async () => {
    const dir = await backupDir();
    await rm(dir, { recursive: true, force: true });
    const svc = service(dir, fakeSpawn().spawn);
    expect(await svc.storageWarnings()).toEqual(['backup_storage_unavailable']);
  });

  it('runs one backup at a time', async () => {
    const dir = await backupDir();
    let releaseDump: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseDump = resolve;
    });
    const { spawn } = fakeSpawn();
    const slowSpawn: ToolSpawn = async (command, args, env) => {
      const result = await spawn(command, args, env);
      if (args[0] !== '--version') {
        await gate;
      }
      return result;
    };
    const svc = service(dir, slowSpawn);
    const first = svc.create();
    await expect(svc.create()).rejects.toMatchObject({ code: 'backup_in_progress', status: 409 });
    releaseDump?.();
    await first;
  });

  it('reports whether a dump is running', async () => {
    const dir = await backupDir();
    let releaseDump: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseDump = resolve;
    });
    const { spawn } = fakeSpawn();
    const slowSpawn: ToolSpawn = async (command, args, env) => {
      const result = await spawn(command, args, env);
      if (args[0] !== '--version') {
        await gate;
      }
      return result;
    };
    const svc = service(dir, slowSpawn);
    expect(svc.isRunning()).toBe(false);
    const first = svc.create();
    // The status API reads this while the job runs (#568): the flag is set
    // before the first await, so it is true the moment create() is called.
    expect(svc.isRunning()).toBe(true);
    releaseDump?.();
    await first;
    expect(svc.isRunning()).toBe(false);
  });

  it('stamps the origin into the manifest (#570)', async () => {
    const dir = await backupDir();
    const record = await service(dir, fakeSpawn().spawn).create('scheduled');
    expect(record.origin).toBe('scheduled');
    const manifest = JSON.parse(
      await readFile(path.join(dir, 'backup-20261226T163000Z.json'), 'utf8'), // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    );
    expect(manifest.origin).toBe('scheduled');
    // The default is 'manual': every new manifest says what made it, so
    // retention can count scheduled backups by the stamp alone.
    const later = service(dir, fakeSpawn().spawn, {
      now: () => new Date('2026-12-27T00:00:00.000Z'),
    });
    expect((await later.create()).origin).toBe('manual');
  });

  it('lists and parses a pre-#570 manifest without an origin', async () => {
    const dir = await backupDir();
    // A manifest written before #570 carries no origin field. It must still
    // parse and list — and retention reads the missing origin as "not
    // scheduled", so the backup is never removed (#570 acceptance).
    await writeFile(path.join(dir, NAME), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    const oldManifest = JSON.stringify({
      name: NAME,
      createdAt: NOW.toISOString(),
      sizeBytes: DUMP_BYTES.byteLength,
      mediarrVersion: '0.10.0',
      schemaVersion: 35,
      postgresVersion: '18.7',
    });
    await writeFile(path.join(dir, 'backup-20261226T163000Z.json'), oldManifest); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    const listed = await service(dir, fakeSpawn().spawn).list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.origin).toBeUndefined();
    expect(BACKUP_DTO.safeParse(listed[0]).success).toBe(true);
  });

  it('reads the version stamps from the database when none are injected', async () => {
    const dir = await backupDir();
    const { spawn } = fakeSpawn();
    const executed: string[] = [];
    const db = {
      execute: async (query: { queryChunks?: Array<string | { value?: unknown }> }) => {
        executed.push(
          (query?.queryChunks ?? [])
            .map((chunk) => (typeof chunk === 'string' ? chunk : String(chunk?.value ?? '')))
            .join(''),
        );
        return executed.length === 1 ? [{ version: '18.7' }] : [{ count: 35 }];
      },
    };
    const svc = createBackupService({
      backupDir: dir,
      databaseUrl: 'postgres://mediarr:s3cret@db:5432/mediarr',
      mediarrVersion: '0.10.0',
      logger: { warn: () => undefined },
      toolSpawn: spawn,
      db: db as unknown as MediarrDb,
    });
    const record = await svc.create();
    expect(record.postgresVersion).toBe('18.7');
    expect(record.schemaVersion).toBe(35);
    // The schema count comes from Drizzle Kit's own migrations table; a
    // mistyped table name would only fail at runtime, inside the job.
    expect(executed.join(' ')).toContain('drizzle.__drizzle_migrations');
  });
});

describe('createBackupService list, cleanup, download, remove (#568)', () => {
  it('lists finished backups newest first and a manifest-less dump by its file', async () => {
    const dir = await backupDir();
    const { spawn } = fakeSpawn();
    const svc = service(dir, spawn);
    const older = service(dir, spawn, { now: () => new Date('2026-12-25T00:00:00.000Z') });
    await older.create();
    await svc.create();
    // A dump whose manifest never landed is a backup copied back for a
    // restore (#569): it is listed by its file alone, not hidden (#568
    // review). Its time is the file's own, pinned here to stay deterministic.
    const copied = path.join(dir, 'backup-20261224T000000Z.dump');
    await writeFile(copied, DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await utimes(copied, new Date('2026-12-24T00:00:00.000Z'), new Date('2026-12-24T00:00:00.000Z')); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory

    const listed = await svc.list();
    expect(listed.map((entry) => entry.name)).toEqual([
      'backup-20261226T163000Z.dump',
      'backup-20261225T000000Z.dump',
      'backup-20261224T000000Z.dump',
    ]);
    const orphaned = listed.at(-1);
    expect(orphaned?.sizeBytes).toBe(DUMP_BYTES.byteLength);
    expect(orphaned?.createdAt).toBe('2026-12-24T00:00:00.000Z');
    expect(orphaned?.mediarrVersion).toBeNull();
    expect(orphaned?.schemaVersion).toBeNull();
    expect(orphaned?.postgresVersion).toBeNull();
  });

  it('sweeps unfinished dumps and orphan manifests, keeps every good file', async () => {
    const dir = await backupDir();
    const { spawn } = fakeSpawn();
    const svc = service(dir, spawn);
    await svc.create();
    // An interrupted dump: the final name is the completion marker, so the
    // partial is the leftover.
    await writeFile(path.join(dir, 'backup-20261227T000000Z.dump.partial'), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    // A manifest whose dump never landed: the crash window between the
    // manifest write and the rename.
    await writeFile(path.join(dir, 'backup-20261228T000000Z.json'), '{}'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    // A backup copied back for a restore (#569): valid name, no manifest —
    // this is what the old sweep deleted, and the manifest is written before
    // the rename now, so a finished dump is always complete (#568 review).
    await writeFile(path.join(dir, 'backup-20261229T000000Z.dump'), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    // Every other file is none of the backup's business, whatever it is
    // named — including anything ending in .partial.
    await writeFile(path.join(dir, 'notes.partial'), 'x'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await writeFile(path.join(dir, 'unrelated.txt'), 'x'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory

    expect(await svc.cleanupPartials()).toBe(2);
    // The good backup, the copied-back dump and the unrelated files survive.
    expect((await readdir(dir)).sort()).toEqual([ // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
      'backup-20261226T163000Z.dump',
      'backup-20261226T163000Z.json',
      'backup-20261229T000000Z.dump',
      'notes.partial',
      'unrelated.txt',
    ]);
  });

  it('keeps a dump whose manifest exists but cannot be read', async () => {
    const dir = await backupDir();
    await writeFile(path.join(dir, NAME), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    // Reading a directory fails with EISDIR, like EACCES or EIO would.
    await mkdir(path.join(dir, 'backup-20261226T163000Z.json')); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    expect(await service(dir, fakeSpawn().spawn).cleanupPartials()).toBe(0);
    expect(await readdir(dir)).toContain(NAME); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
  });

  it('tolerates a missing backup directory in the sweep', async () => {
    const dir = await backupDir();
    await rm(dir, { recursive: true, force: true });
    expect(await service(dir, fakeSpawn().spawn).cleanupPartials()).toBe(0);
  });

  it('rejects names that could leave the backup directory', async () => {
    const dir = await backupDir();
    const svc = service(dir, fakeSpawn().spawn);
    for (const bad of ['../../etc/passwd', 'backup-20261226T163000Z.dump/../../x', 'x.dump']) {
      await expect(svc.openDownload(bad)).rejects.toMatchObject({ status: 400 });
      await expect(svc.remove(bad)).rejects.toMatchObject({ status: 400 });
    }
  });

  it('streams a finished backup and removes it, 404s an unknown one', async () => {
    const dir = await backupDir();
    const { spawn } = fakeSpawn();
    const svc = service(dir, spawn);
    await svc.create();

    const { stream, record } = await svc.openDownload(NAME);
    expect(record.name).toBe(NAME);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
    }
    expect(Buffer.concat(chunks)).toEqual(DUMP_BYTES);

    await expect(svc.openDownload('backup-20200101T000000Z.dump')).rejects.toMatchObject({
      code: 'no_such_backup',
      status: 404,
    });
    expect(await svc.remove(NAME)).toBe(true);
    expect(await readdir(dir)).toEqual([]); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await expect(svc.remove(NAME)).rejects.toMatchObject({ code: 'no_such_backup' });
  });

  it('streams and removes a manifest-less dump', async () => {
    const dir = await backupDir();
    const svc = service(dir, fakeSpawn().spawn);
    // What a restore copied back looks like (#569): listed, downloadable and
    // deletable — the file alone attests everything the API can say about it.
    await writeFile(path.join(dir, NAME), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory

    const { stream, record } = await svc.openDownload(NAME);
    expect(record.name).toBe(NAME);
    expect(record.sizeBytes).toBe(DUMP_BYTES.byteLength);
    expect(record.mediarrVersion).toBeNull();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
    }
    expect(Buffer.concat(chunks)).toEqual(DUMP_BYTES);

    expect(await svc.remove(NAME)).toBe(true);
    expect(await readdir(dir)).toEqual([]); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
  });

  it('lets an unexpected failure escape as a failed job', async () => {
    const dir = await backupDir();
    const svc = service(dir, async () => {
      throw new Error('boom');
    });
    await expect(svc.create()).rejects.toThrow('boom');
  });

  it('classifies a BackupError through its status and code', () => {
    const error = new BackupError(409, 'backup_in_progress');
    expect(error.status).toBe(409);
    expect(error.code).toBe('backup_in_progress');
    expect(error.message).toBe('backup_in_progress');
  });
});