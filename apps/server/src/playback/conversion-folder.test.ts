import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createConversionFolder } from './conversion-folder.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  return { ...original, rmSync: vi.fn(original.rmSync) };
});

const MINUTE = 60_000;
const HERE = createHash('sha256').update(hostname()).digest('hex').slice(0, 8);
const ELSEWHERE = HERE === '00000000' ? '11111111' : '00000000';
const nameOf = (computer: string, pid: number | undefined) =>
  `mediarr-conversion-${computer}-${pid}-0123abcd`;

let parent: string;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'Date'], now: Date.now() });
  parent = await mkdtemp(join(tmpdir(), 'mediarr-test-'));
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(parent, { recursive: true, force: true });
});

/** A process that has ended. */
const crashedPid = () => spawnSync(process.execPath, ['-e', '']).pid;

/** As if its server last gave a sign of life so long ago. */
async function leave(name: string, ageMs = 0): Promise<void> {
  await mkdir(join(parent, name));
  await writeFile(join(parent, name, '0.m4s'), '');
  const at = new Date(Date.now() - ageMs);
  await utimes(join(parent, name), at, at);
}

it('deletes what a crashed server left, and nothing else', async () => {
  // In a container, every server has the same number.
  for (const pid of [crashedPid(), process.pid]) await leave(nameOf(HERE, pid));
  const others = [nameOf(HERE, process.ppid), 'mediarr-conversion-', 'mediarr-conversion-1', 'photos'];
  for (const name of others) await leave(name, 60 * MINUTE);

  const folder = createConversionFolder(parent, { warn: vi.fn() });
  expect((await readdir(parent)).sort()).toEqual([...others, basename(folder)].sort());
  expect(await readdir(folder)).toEqual([]);
});

it('leaves the folder of another container alone for as long as that shows life', async () => {
  // Its processes cannot be seen from here, and one here may have the same number.
  const name = nameOf(ELSEWHERE, process.pid);
  await leave(name, 5 * MINUTE);
  const own = basename(createConversionFolder(parent, { warn: vi.fn() }));
  expect((await readdir(parent)).sort()).toEqual([name, own].sort());
  vi.advanceTimersByTime(6 * MINUTE);
  expect(await readdir(parent)).toEqual([own]);
});

it('shows life itself', async () => {
  const folder = createConversionFolder(parent, { warn: vi.fn() });
  vi.advanceTimersByTime(30 * MINUTE);
  expect(Date.now() - (await stat(folder)).mtimeMs).toBeLessThan(2 * MINUTE);
});

it('is there although an old folder cannot be deleted, and says so once', async () => {
  await leave(nameOf(HERE, crashedPid()));
  vi.mocked(fs.rmSync).mockImplementation(() => {
    throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
  });
  const warn = vi.fn();
  const folder = createConversionFolder(parent, { warn });
  vi.advanceTimersByTime(3 * MINUTE);
  vi.mocked(fs.rmSync).mockReset();
  expect(await readdir(folder)).toEqual([]);
  expect(warn).toHaveBeenCalledOnce();
});

it.runIf(process.platform === 'linux')('ends a paused program that a crashed server left', async () => {
  const own = join(parent, nameOf(HERE, crashedPid()), 'one');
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
