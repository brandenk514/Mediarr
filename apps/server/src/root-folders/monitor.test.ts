import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RootFolderState } from '@mediarr/shared';
import { runRootFolderCheck } from '../jobs/root-folder-check.js';
import { createFsGate, FsGateError, type FsGate } from '../media-files/fs-gate.js';
import { createRootFolderMonitor, inspectRootFolder } from './monitor.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

/** Root bypasses permission bits, so these cases would prove nothing. */
const runningAsRoot = process.getuid?.() === 0;

describe('inspectRootFolder against a real temp directory', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mediarr-rootfolder-'));
  });
  afterEach(async () => {
    await chmod(dir, 0o700);
    await rm(dir, { recursive: true, force: true });
  });

  it('finds a writable folder, also through a symlink', async () => {
    expect(await inspectRootFolder(dir)).toBe('writable');
    await symlink(dir, join(dir, 'link'));
    expect(await inspectRootFolder(join(dir, 'link'))).toBe('writable');
  });

  it('tells a missing folder from something that is not one', async () => {
    const file = join(dir, 'file.txt');
    await writeFile(file, 'x');
    expect(await inspectRootFolder(join(dir, 'missing'))).toBe('not_found');
    expect(await inspectRootFolder(join(file, 'sub'))).toBe('not_found');
    expect(await inspectRootFolder(file)).toBe('not_a_directory');
  });

  it.skipIf(runningAsRoot).each([
    [0o555, 'read_only'],
    // Without the search bit, or without the read bit, files stay out of reach.
    [0o600, 'no_permission'],
    [0o300, 'no_permission'],
  ] as const)('reads the permissions of the folder (mode %i)', async (mode, state) => {
    await chmod(dir, mode);
    expect(await inspectRootFolder(dir)).toBe(state);
  });
});

describe('createRootFolderMonitor', () => {
  it('knows nothing before the first check, then remembers the latest one', async () => {
    let state: RootFolderState = 'writable';
    const monitor = createRootFolderMonitor({ gate: createFsGate(), inspect: async () => state });
    expect(monitor.status('/a')).toEqual({ state: 'unknown', checkedAt: null });
    await monitor.check('/a');
    expect(monitor.status('/a')).toEqual({ state: 'writable', checkedAt: expect.any(Date) });
    state = 'not_found';
    await expect(monitor.check('/a')).resolves.toMatchObject({ state: 'not_found' });
    expect(monitor.status('/a').state).toBe('not_found');
  });

  it('reports a folder that does not answer, and claims nothing it could not check', async () => {
    let code: 'unresponsive' | 'busy' | null = null;
    const gate: FsGate = {
      run: (_folder, task) => (code === null ? task() : Promise.reject(new FsGateError(code))),
    };
    const monitor = createRootFolderMonitor({ gate, inspect: async () => 'writable' });
    await monitor.check('/a');
    code = 'unresponsive';
    expect((await monitor.check('/a')).state).toBe('unresponsive');
    code = 'busy';
    expect((await monitor.check('/a')).state).toBe('unknown');
    expect(monitor.status('/a').state).toBe('unknown');
  });
});

describe('runRootFolderCheck', () => {
  it('checks every folder, logs changes without paths, and forgets removed folders', async () => {
    const states = new Map<string, RootFolderState>([
      ['/data/tv', 'writable'],
      ['/data/movies', 'not_found'],
    ]);
    const monitor = createRootFolderMonitor({
      gate: createFsGate(),
      inspect: async (path) => states.get(path) ?? 'io_error',
    });
    let rows = ['/data/tv', '/data/movies'].map((path, index) => ({
      id: `rf-${index}`,
      moduleId: 'tv' as const,
      path,
      createdAt: new Date(0),
    }));
    const logger = { info: vi.fn(), warn: vi.fn() };
    const run = () => runRootFolderCheck({ list: async () => rows }, monitor, logger);

    expect(await run()).toEqual({ checked: 2, unreachable: 1, notChecked: 0 });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    await run();
    expect(logger.warn).toHaveBeenCalledTimes(1);

    states.set('/data/tv', 'unresponsive');
    await run();
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify([logger.warn.mock.calls, logger.info.mock.calls])).not.toContain('/data');

    rows = rows.slice(1);
    await run();
    expect(monitor.status('/data/tv').state).toBe('unknown');
  });
});
