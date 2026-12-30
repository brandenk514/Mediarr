import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import type { Logger } from '../lib/logger.js';

/* eslint-disable security/detect-non-literal-fs-filename -- the configured folder, and names that Mediarr gave */

/** Such as `mediarr-conversion-1f0c2a9b-42-5d3e8f10`: the computer, the process, and anything. */
const NAME = /^mediarr-conversion-([0-9a-f]{8})-(\d+)-[0-9a-f]{8}$/;
/** Every container has a name of its own, and sees only its own processes. */
const COMPUTER = createHash('sha256').update(hostname()).digest('hex').slice(0, 8);

const SIGN_OF_LIFE_EVERY_MS = 60_000;
/** A folder of another computer or container without a sign for so long is left over. */
const LEFT_OVER_AFTER_MS = 10 * 60_000;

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
 * same computer or in another container, keeps its folder. Without a folder the
 * server starts all the same, and tries again when there is something to convert.
 */
export function createConversionFolder(parent: string, logger: Pick<Logger, 'warn'>): string {
  const name = `mediarr-conversion-${COMPUTER}-${process.pid}-${randomUUID().slice(0, 8)}`;
  const folder = join(resolve(parent), name);
  /** Said once, and not every minute. */
  const undeletable = new Set<string>();
  function removeLeftOver(): void {
    for (const left of leftOver(realpathSync(parent), name)) {
      try {
        endProgramsIn(left);
        rmSync(left, { recursive: true, force: true });
      } catch (error) {
        // Such as one of another user. It is in nobody's way.
        if (undeletable.has(left)) continue;
        undeletable.add(left);
        logger.warn({ err: error }, 'An old folder for converted videos could not be deleted');
      }
    }
  }
  try {
    mkdirSync(parent, { recursive: true });
    mkdirSync(folder, { mode: 0o700 });
    removeLeftOver();
  } catch (error) {
    logger.warn({ err: error }, 'The folder for converted videos cannot be used: see CONVERSION_DIR');
  }
  setInterval(() => {
    try {
      const now = new Date();
      utimesSync(folder, now, now);
      removeLeftOver();
    } catch {
      // It is made again when it is needed.
    }
  }, SIGN_OF_LIFE_EVERY_MS).unref();
  return folder;
}

function leftOver(parent: string, own: string): string[] {
  return readdirSync(parent).flatMap((name) => {
    const [, computer, pid] = NAME.exec(name) ?? [];
    if (computer === undefined || name === own) return [];
    const folder = join(parent, name);
    const isLeftOver =
      computer === COMPUTER ? !isRunning(Number(pid)) : !showsLife(folder);
    return isLeftOver ? [folder] : [];
  });
}

function showsLife(folder: string): boolean {
  const { mtimeMs } = statSync(folder, { throwIfNoEntry: false }) ?? { mtimeMs: 0 };
  return Date.now() - mtimeMs < LEFT_OVER_AFTER_MS;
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
