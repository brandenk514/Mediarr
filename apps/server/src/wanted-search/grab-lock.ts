import type { WantedModule } from '@mediarr/shared';

/**
 * One automatic grab at a time per module (#595). Whoever holds it can look
 * whether an item is taken and grab for it without another search doing the
 * same in between. The sweeps and Get run in one process, so this is enough.
 */
export type GrabLock = <T>(module: WantedModule, run: () => Promise<T>) => Promise<T>;

export function createGrabLock(): GrabLock {
  const last = new Map<WantedModule, Promise<unknown>>();
  return (module, run) => {
    const turn = (last.get(module) ?? Promise.resolve()).then(run);
    // A grab that fails must not stop the ones behind it.
    last.set(
      module,
      turn.catch(() => undefined),
    );
    return turn;
  };
}
