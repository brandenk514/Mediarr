import { mkdirSync, readdirSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Logger } from '../lib/logger.js';

/* eslint-disable security/detect-non-literal-fs-filename -- the configured folder, and names that Mediarr gave */

const PREFIX = 'mediarr-conversion-';

function isRunning(pid: number): boolean {
  // In a container, the server before this one had the same number.
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * This process's own folder for converted videos (issue #609). Removes those
 * of servers that crashed; one that still runs, such as another install on the
 * same computer, keeps its folder. Without a folder the server starts all the
 * same, and refuses to convert.
 */
export function createConversionFolder(parent: string, logger: Pick<Logger, 'warn'>): string {
  const folder = join(resolve(parent), `${PREFIX}${process.pid}`);
  try {
    mkdirSync(parent, { recursive: true });
    removeStale(realpathSync(parent));
    mkdirSync(folder, { mode: 0o700 });
  } catch (error) {
    logger.warn({ err: error }, 'The folder for converted videos cannot be used: see CONVERSION_DIR');
  }
  return folder;
}

function removeStale(parent: string): void {
  for (const name of readdirSync(parent)) {
    const pid = Number(name.startsWith(PREFIX) ? name.slice(PREFIX.length) : NaN);
    if (!(pid > 0) || isRunning(pid)) continue;
    const folder = join(parent, name);
    endProgramsIn(folder);
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Outside a container, an ffmpeg that was paused when its server crashed would
 * wait forever. It is found by the folder that it works in, which only Linux tells.
 */
function endProgramsIn(folder: string): void {
  if (process.platform !== 'linux') return;
  for (const pid of readdirSync('/proc').map(Number)) {
    if (!(pid > 0)) continue;
    try {
      if (readlinkSync(`/proc/${pid}/cwd`).startsWith(`${folder}/`)) process.kill(pid, 'SIGKILL');
    } catch {
      // It has ended, or belongs to another user.
    }
  }
}
