/**
 * Keeps the switch between the library sources (issue #646) apart from the jobs
 * that write or read the same rows: an import that began before the switch
 * would link titles to the media server again after it, and a search that began
 * before it would go on without the pause.
 */
export interface WorkGate {
  /** Runs a job; it first waits for a switch that is going on. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** Runs the switch once nothing else does; null when a job keeps on running. */
  alone<T>(work: () => Promise<T>): Promise<{ result: T } | null>;
}

/** A request must not hang for as long as an import or a search can take. */
const PATIENCE_MS = 5_000;

export function createWorkGate(patienceMs = PATIENCE_MS): WorkGate {
  let running = 0;
  /** Settles when the switch has ended; null while there is none. */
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
