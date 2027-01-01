/**
 * Keeps matching an older library (issue #648) apart from the jobs that write
 * or read the same rows: an identification that began before it would go on
 * with titles that are gone, and a search with files that were not there yet.
 */
export interface WorkGate {
  /** Runs a job; it first waits for matching that is going on. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** Matches the library once nothing else does; null when a job keeps on running. */
  alone<T>(work: () => Promise<T>): Promise<{ result: T } | null>;
}

/** A request must not hang for as long as an identification or a search can take. */
const PATIENCE_MS = 5_000;

export function createWorkGate(patienceMs = PATIENCE_MS): WorkGate {
  let running = 0;
  /** Settles when that has ended; null while there is none. */
  let closed: Promise<void> | null = null;
  let onIdle: (() => void) | null = null;

  return {
    async run(work) {
      while (closed !== null) await closed;
      running += 1;
      try {
        return await work();
      } finally {
        running -= 1;
        if (running === 0) onIdle?.();
      }
    },

    async alone(work) {
      if (closed !== null) return null;
      let open!: () => void;
      closed = new Promise((resolve) => (open = resolve));
      let timer: NodeJS.Timeout | undefined;
      try {
        if (running > 0) {
          const isIdle = await new Promise<boolean>((resolve) => {
            onIdle = () => resolve(true);
            timer = setTimeout(() => resolve(false), patienceMs);
          });
          if (!isIdle) return null;
        }
        return { result: await work() };
      } finally {
        clearTimeout(timer);
        onIdle = null;
        closed = null;
        open();
      }
    },
  };
}
