/**
 * Bounds filesystem work on media folders in time and in threads (issue
 * #604). A call on a dead network mount cannot be cancelled and holds one of
 * libuv's threads until the mount answers, so:
 *
 * - each folder gets one thread at a time, and all folders together get half
 *   of the threads, however many requests arrive before the first one times out;
 * - a folder whose call is overdue is refused at once until that call returns.
 *
 * Everything that touches a media folder outside an import shares one gate:
 * a second one would hand out the same threads again.
 */

/** Long enough for a sleeping disk to spin up, well inside nginx's 60 s. */
const TIMEOUT_MS = 15_000;

/**
 * Half of libuv's threads, so the rest of the server always has the other
 * half. libuv has four unless UV_THREADPOOL_SIZE says otherwise;
 * Dockerfile.server raises it, because one NAS that is offline often holds a
 * root folder of every module.
 */
function halfOfThreads(): number {
  const configured = Number(process.env.UV_THREADPOOL_SIZE);
  return Math.max(1, Math.floor((configured > 0 ? configured : 4) / 2));
}

export class FsGateError extends Error {
  constructor(
    /**
     * `unresponsive`: this folder did not answer. `busy`: other folders that
     * do not answer hold every thread, so nothing is known about this one.
     */
    readonly code: 'unresponsive' | 'busy',
  ) {
    super(code);
    this.name = 'FsGateError';
  }
}

export interface FsGate {
  /**
   * Runs `task` once `folder` has its turn. The time limit includes the wait.
   * The task must make its filesystem calls one after another: it is given
   * one thread.
   */
  run<T>(folder: string, task: () => Promise<T>): Promise<T>;
}

interface Waiting {
  folder: string;
  start(): void;
}

export function createFsGate({
  timeoutMs = TIMEOUT_MS,
  maxRunning = halfOfThreads(),
}: { timeoutMs?: number; maxRunning?: number } = {}): FsGate {
  /** Folders with a running task; true once it is overdue. */
  const running = new Map<string, boolean>();
  const waiting: Waiting[] = [];

  function allOverdue(): boolean {
    return running.size >= maxRunning && [...running.values()].every(Boolean);
  }

  function startWaiting(): void {
    while (running.size < maxRunning) {
      const index = waiting.findIndex(({ folder }) => !running.has(folder));
      if (index === -1) return;
      const [next] = waiting.splice(index, 1);
      next?.start();
    }
  }

  return {
    run<T>(folder: string, task: () => Promise<T>): Promise<T> {
      if (running.get(folder) === true) {
        return Promise.reject(new FsGateError('unresponsive'));
      }
      if (allOverdue()) {
        return Promise.reject(new FsGateError('busy'));
      }
      return new Promise<T>((resolve, reject) => {
        let started = false;
        const entry: Waiting = {
          folder,
          start() {
            started = true;
            running.set(folder, false);
            void (async () => {
              try {
                resolve(await task());
              } catch (error) {
                reject(error);
              } finally {
                clearTimeout(timer);
                running.delete(folder);
                startWaiting();
              }
            })();
          },
        };
        const timer = setTimeout(() => {
          if (started) {
            running.set(folder, true);
            reject(new FsGateError('unresponsive'));
            return;
          }
          waiting.splice(waiting.indexOf(entry), 1);
          reject(new FsGateError(running.has(folder) ? 'unresponsive' : 'busy'));
        }, timeoutMs);
        waiting.push(entry);
        startWaiting();
      });
    },
  };
}
