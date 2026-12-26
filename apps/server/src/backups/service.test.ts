import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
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

/** A pg_dump stand-in: --version answers, a dump writes real bytes. */
function fakeSpawn(overrides: Partial<{ dumpCode: number; dumpStderr: string }> = {}): {
  spawn: ToolSpawn;
  calls: SpawnCall[];
} {
  const calls: SpawnCall[] = [];
  const spawn: ToolSpawn = async (command, args, env) => {
    calls.push({ command, args, env });
    if (args[0] === '--version') {
      return { code: 0, stdout: 'pg_dump (PostgreSQL) 18.7', stderr: '' };
    }
    const fileArg = args.find((arg) => arg.startsWith('--file='));
    if (fileArg !== undefined) {
      await writeFile(fileArg.slice('--file='.length), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    }
    return {
      code: overrides.dumpCode ?? 0,
      stdout: '',
      stderr: overrides.dumpStderr ?? '',
    };
  };
  return { spawn, calls };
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
    });
    expect(BACKUP_DTO.safeParse(record).success).toBe(true);
    const dump = await stat(path.join(dir, NAME)); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    expect(dump.size).toBe(DUMP_BYTES.byteLength);
    expect(dump.mode & 0o777).toBe(0o600);
    const manifest = JSON.parse(
      await readFile(path.join(dir, 'backup-20261226T163000Z.json'), 'utf8'), // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    );
    expect(manifest.name).toBe(NAME);
    expect((await readdir(dir)).sort()).toEqual([ // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
      'backup-20261226T163000Z.dump',
      'backup-20261226T163000Z.json',
    ]);
    // The dump runs against the absolute partial path, not the server cwd.
    expect(calls.at(-1)?.args).toContain(`--file=${path.join(dir, NAME)}.partial`);
  });

  it('keeps the database password out of argv and in libpq env', async () => {
    const dir = await backupDir();
    const { spawn, calls } = fakeSpawn();
    await service(dir, spawn).create();

    const dumpCall = calls.at(-1);
    expect(dumpCall?.command).toBe('pg_dump');
    expect(dumpCall?.args.join(' ')).not.toContain('s3cret');
    expect(dumpCall?.env.PGPASSWORD).toBe('s3cret');
    expect(dumpCall?.env.PGHOST).toBe('db');
    expect(dumpCall?.env.PGDATABASE).toBe('mediarr');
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
  it('lists finished backups newest first and skips manifest-less dumps', async () => {
    const dir = await backupDir();
    const { spawn } = fakeSpawn();
    const svc = service(dir, spawn);
    const older = service(dir, spawn, { now: () => new Date('2026-12-25T00:00:00.000Z') });
    await older.create();
    await svc.create();
    // A dump whose manifest never landed is not a backup (#568 acceptance).
    await writeFile(path.join(dir, 'backup-20261224T000000Z.dump'), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory

    const listed = await svc.list();
    expect(listed.map((entry) => entry.name)).toEqual([
      'backup-20261226T163000Z.dump',
      'backup-20261225T000000Z.dump',
    ]);
  });

  it('sweeps partials and orphans on startup without touching good backups', async () => {
    const dir = await backupDir();
    const { spawn } = fakeSpawn();
    const svc = service(dir, spawn);
    await svc.create();
    await writeFile(path.join(dir, 'backup-20261227T000000Z.dump.partial'), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await writeFile(path.join(dir, 'backup-20261228T000000Z.dump'), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    await writeFile(path.join(dir, 'unrelated.txt'), 'x'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory

    expect(await svc.cleanupPartials()).toBe(2);
    // The good backup and the unrelated file both survive the sweep.
    expect((await readdir(dir)).sort()).toEqual([ // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
      'backup-20261226T163000Z.dump',
      'backup-20261226T163000Z.json',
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