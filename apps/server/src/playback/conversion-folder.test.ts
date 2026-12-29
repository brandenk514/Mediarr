import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createConversionFolder } from './conversion-folder.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

let parent: string;
beforeEach(async () => {
  parent = await mkdtemp(join(tmpdir(), 'mediarr-test-'));
});
afterEach(() => rm(parent, { recursive: true, force: true }));

it('deletes what a crashed server left, and nothing else', async () => {
  const crashed = spawnSync(process.execPath, ['-e', '']).pid;
  // In a container, every server has the same number.
  for (const pid of [crashed, process.pid]) {
    await mkdir(join(parent, `mediarr-conversion-${pid}`));
    await writeFile(join(parent, `mediarr-conversion-${pid}`, '0.m4s'), '');
  }
  const others = [`mediarr-conversion-${process.ppid}`, 'mediarr-conversion-', 'photos'];
  for (const name of others) await mkdir(join(parent, name));

  const folder = createConversionFolder(parent, { warn: vi.fn() });
  expect(folder).toBe(join(parent, `mediarr-conversion-${process.pid}`));
  expect((await readdir(parent)).sort()).toEqual(
    [...others, `mediarr-conversion-${process.pid}`].sort(),
  );
  expect(await readdir(folder)).toEqual([]);
});

it.runIf(process.platform === 'linux')('ends a paused program that a crashed server left', async () => {
  const crashed = spawnSync(process.execPath, ['-e', '']).pid;
  const own = join(parent, `mediarr-conversion-${crashed}`, 'one');
  await mkdir(own, { recursive: true });
  const program = spawn('sleep', ['60'], { cwd: own });
  program.kill('SIGSTOP');
  const signal = new Promise((resolve) => program.on('exit', (_code, name) => resolve(name)));
  createConversionFolder(parent, { warn: vi.fn() });
  expect(await signal).toBe('SIGKILL');
});

it('does not keep the server from starting when there is no place for it', async () => {
  await writeFile(join(parent, 'file'), '');
  const warn = vi.fn();
  createConversionFolder(join(parent, 'file', 'below'), { warn });
  expect(warn).toHaveBeenCalledOnce();
});
