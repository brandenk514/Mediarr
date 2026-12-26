import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { JOB_NAMES } from '@mediarr/queue';
import { BACKUP_INFO_DTO, type BackupLastResultDto, type BackupStatusDto } from '@mediarr/shared';
import { backupRoutes } from './routes.js';
import { createBackupService, type BackupService, type ToolSpawn } from './service.js';
import type { BackupStatusStore } from './status.js';

const servers: Server[] = [];
const dirs: string[] = [];

afterAll(async () => {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const DUMP_BYTES = Buffer.from('custom-format-dump');

/** A pg_dump stand-in: --version answers, a dump writes real bytes. */
const fakeSpawn: ToolSpawn = async (_command, args) => {
  if (args[0] === '--version') {
    return { code: 0, stdout: 'pg_dump (PostgreSQL) 18.7', stderr: '' };
  }
  const fileArg = args.find((arg) => arg.startsWith('--file='));
  if (fileArg !== undefined) {
    await writeFile(fileArg.slice('--file='.length), DUMP_BYTES); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
  }
  return { code: 0, stdout: '', stderr: '' };
};

/** A settings-store stand-in: returns what was last set, records both calls. */
function fakeStatusStore(): BackupStatusStore {
  let stored: BackupLastResultDto | null = null;
  return {
    get: vi.fn(async () => stored),
    set: vi.fn(async (result: BackupLastResultDto) => {
      stored = result;
    }),
  };
}

async function mount(
  toolSpawn: ToolSpawn = fakeSpawn,
): Promise<{
  url: string;
  enqueue: ReturnType<typeof vi.fn>;
  backupStatus: BackupStatusStore;
  service: BackupService;
  createBackup: () => Promise<string>;
}> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mediarr-backup-routes-'));
  dirs.push(dir);
  const service = createBackupService({
    backupDir: dir,
    databaseUrl: 'postgres://mediarr:s3cret@db:5432/mediarr',
    mediarrVersion: '0.10.0',
    logger: { warn: () => undefined },
    toolSpawn,
    fetchVersions: async () => ({ schemaVersion: 35, postgresVersion: '18.7' }),
    now: () => new Date('2026-12-26T16:30:00.000Z'),
  });
  const enqueue = vi.fn(async () => 'job-1');
  const backupStatus = fakeStatusStore();
  const app = express();
  app.use('/api/v1/backups', backupRoutes({ service, backupStatus, enqueueJob: enqueue }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: error.message });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return {
    url: `http://127.0.0.1:${port}/api/v1/backups`,
    enqueue,
    backupStatus,
    service,
    createBackup: async () => (await service.create()).name,
  };
}

const NAME = 'backup-20261226T163000Z.dump';

describe('GET|POST|DELETE /api/v1/backups (#568)', () => {
  it('enqueues the create job under one fixed id and answers 202', async () => {
    const { url, enqueue } = await mount();
    const res = await fetch(`${url}/`, { method: 'POST' });
    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toEqual({ jobId: 'job-1' });
    expect(enqueue).toHaveBeenCalledWith(JOB_NAMES.backupCreate, {}, {
      jobId: 'mediarr-backup-create',
      removeOnComplete: true,
      removeOnFail: true,
    });
  });

  it('lists finished backups and serves them for download', async () => {
    const { url, createBackup } = await mount();
    expect(await (await fetch(`${url}/`)).json()).toEqual([]);
    expect(await createBackup()).toBe(NAME);

    const list = (await (await fetch(`${url}/`)).json()) as Array<{ name: string }>;
    expect(list).toHaveLength(1);
    expect(list[0]?.name).toBe(NAME);

    const res = await fetch(`${url}/${NAME}/download`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain(NAME);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(DUMP_BYTES);
  });

  it('states what a backup contains and that the key never is one', async () => {
    const { url } = await mount();
    const res = await fetch(`${url}/info`);
    expect(res.status).toBe(200);
    const info = BACKUP_INFO_DTO.parse(await res.json());
    expect(info.credentialKeyIncluded).toBe(false);
    expect(info.note).toContain('CREDENTIAL_KEY');
  });

  it('reports the last result and the storage warnings on /status', async () => {
    const { url, backupStatus } = await mount();
    const fresh = (await (await fetch(`${url}/status`)).json()) as BackupStatusDto;
    expect(fresh).toMatchObject({ running: false, lastResult: null });
    // A throwaway directory is never a mount of its own: an install without
    // the backups volume keeps its dumps inside the container (#568 review).
    expect(fresh.warnings).toEqual(['backup_dir_not_mounted']);

    // The 202 already went out when the job runs: the outcome has to be
    // readable after the fact (#568; #570/#571 show it).
    await backupStatus.set({ at: '2026-12-26T16:31:00.000Z', ok: false, code: 'disk_full' });
    const failed = (await (await fetch(`${url}/status`)).json()) as BackupStatusDto;
    expect(failed.lastResult).toEqual({
      at: '2026-12-26T16:31:00.000Z',
      ok: false,
      code: 'disk_full',
    });
  });

  it('reports a running dump on /status', async () => {
    let releaseDump: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseDump = resolve;
    });
    const { url, service } = await mount(async (command, args, env) => {
      const result = await fakeSpawn(command, args, env);
      if (args[0] !== '--version') {
        await gate;
      }
      return result;
    });
    const running = service.create();
    const during = (await (await fetch(`${url}/status`)).json()) as BackupStatusDto;
    expect(during.running).toBe(true);
    releaseDump?.();
    await running;
    const after = (await (await fetch(`${url}/status`)).json()) as BackupStatusDto;
    expect(after).toMatchObject({ running: false, lastResult: null });
  });

  it('rejects names that could leave the backup directory before the service', async () => {
    const { url } = await mount();
    for (const bad of ['..%2F..%2Fetc%2Fpasswd', 'not-a-backup.dump', `${NAME}/../x`]) {
      const res = await fetch(`${url}/${bad}/download`);
      expect(res.status, bad).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
      const del = await fetch(`${url}/${bad}`, { method: 'DELETE' });
      expect(del.status, bad).toBe(400);
    }
  });

  it('answers 404 no_such_backup for unknown names on download and delete', async () => {
    const { url } = await mount();
    const missing = await fetch(`${url}/${NAME}/download`);
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toEqual({ error: 'no_such_backup' });

    const del = await fetch(`${url}/${NAME}`, { method: 'DELETE' });
    expect(del.status).toBe(404);
    await expect(del.json()).resolves.toEqual({ error: 'no_such_backup' });
  });

  it('deletes a finished backup once, then 404s', async () => {
    const { url, createBackup } = await mount();
    await createBackup();
    const del = await fetch(`${url}/${NAME}`, { method: 'DELETE' });
    expect(del.status).toBe(204);
    const again = await fetch(`${url}/${NAME}`, { method: 'DELETE' });
    expect(again.status).toBe(404);
    expect(await (await fetch(`${url}/`)).json()).toEqual([]);
  });

  it('answers a static code for list and create when the storage is missing', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'mediarr-backup-gone-'));
    dirs.push(dir);
    await rm(dir, { recursive: true, force: true });
    const service = createBackupService({
      backupDir: dir,
      databaseUrl: 'postgres://mediarr:s3cret@db:5432/mediarr',
      mediarrVersion: '0.10.0',
      logger: { warn: () => undefined },
      toolSpawn: fakeSpawn,
      fetchVersions: async () => ({ schemaVersion: 35, postgresVersion: '18.7' }),
    });
    const app = express();
    const enqueueJob = vi.fn(async () => 'job-1');
    app.use('/api/v1/backups', backupRoutes({ service, backupStatus: fakeStatusStore(), enqueueJob }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    servers.push(server);

    for (const method of ['GET', 'POST']) {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/backups/`, { method });
      expect(res.status, method).toBe(503);
      expect(await res.json()).toEqual({ error: 'backup_storage_unavailable' });
    }
    expect(enqueueJob).not.toHaveBeenCalled();
    await expect(service.create()).rejects.toMatchObject({ code: 'backup_storage_unavailable' });
  });
});