/**
 * Bounds filesystem work on media folders in time and in threads (issue
 * #604). A call on a dead network mount cannot be cancelled and holds one of
 * libuv's threads until the mount answers, so:
 *
 * - each folder gets one thread at a time, and all folders together get half
 *   of the threads, however many requests arrive before the first one times out;
 * - the check before an import may use a quarter more, so folders that are
 *   offline do not keep files from being imported into one that works;
 * - a folder whose call is overdue is refused at once until that call returns.
 *
 * Everything that touches a media folder outside an import shares one gate:
 * a second one would hand out the same threads again.
 */

/** Long enough for a sleeping disk to spin up, well inside nginx's 60 s. */
const TIMEOUT_MS = 15_000;

/**
 * libuv has four threads unless UV_THREADPOOL_SIZE says otherwise;
 * Dockerfile.server raises it, because one NAS that is offline often holds a
 * root folder of every module.
 */
function threadCount(): number {
  const configured = Number(process.env.UV_THREADPOOL_SIZE);
  return configured > 0 ? configured : 4;
}

/** Half of the threads, so the rest of the server always has the others. */
function halfOfThreads(): number {
  return Math.max(1, Math.floor(threadCount() / 2));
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

export interface FsGateOptions {
  /** For the check before an import: may also use the threads kept for it. */
  forImport?: boolean;
  /**
   * For what has to happen in the end, such as closing a file: waits for its
   * turn however long that takes, and is never refused or given up on.
   */
  mustRun?: boolean;
}

export interface FsGate {
  /**
   * Runs `task` once `folder` has its turn. The time limit includes the wait,
   * except with `mustRun`.
   * The task must make its filesystem calls one after another: it is given
   * one thread.
   */
  run<T>(folder: string, task: () => Promise<T>, options?: FsGateOptions): Promise<T>;
}

interface Waiting {
  folder: string;
  /** Starts only while fewer folders than this have a running task. */
  limit: number;
  start(): void;
}

export function createFsGate({
  timeoutMs = TIMEOUT_MS,
  maxRunning = halfOfThreads(),
  keptForImports = Math.floor(threadCount() / 4),
}: { timeoutMs?: number; maxRunning?: number; keptForImports?: number } = {}): FsGate {
  /** Folders with a running task; true once it is overdue. */
  const running = new Map<string, boolean>();
  const waiting: Waiting[] = [];

  function allOverdue(limit: number): boolean {
    return running.size >= limit && [...running.values()].every(Boolean);
  }

  function startWaiting(): void {
    for (;;) {
      const index = waiting.findIndex(
        ({ folder, limit }) => running.size < limit && !running.has(folder),
      );
      if (index === -1) return;
      const [next] = waiting.splice(index, 1);
      next?.start();
    }
  }

  return {
    run<T>(
      folder: string,
      task: () => Promise<T>,
      { forImport = false, mustRun = false }: FsGateOptions = {},
    ): Promise<T> {
      const limit = forImport ? maxRunning + keptForImports : maxRunning;
      if (!mustRun && running.get(folder) === true) {
        return Promise.reject(new FsGateError('unresponsive'));
      }
      if (!mustRun && allOverdue(limit)) {
        return Promise.reject(new FsGateError('busy'));
      }
      return new Promise<T>((resolve, reject) => {
        let started = false;
        let timer: NodeJS.Timeout | undefined;
        const entry: Waiting = {
          folder,
          limit,
          start() {
            started = true;
            running.set(folder, false);
            // Others are refused while it is overdue, but it is not given up on.
            if (mustRun) timer = setTimeout(() => running.set(folder, true), timeoutMs);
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
        if (!mustRun) {
          timer = setTimeout(() => {
            if (started) {
              running.set(folder, true);
              reject(new FsGateError('unresponsive'));
              return;
            }
            waiting.splice(waiting.indexOf(entry), 1);
            reject(new FsGateError(running.has(folder) ? 'unresponsive' : 'busy'));
          }, timeoutMs);
        }
        waiting.push(entry);
        startWaiting();
      });
    },
  };
}
