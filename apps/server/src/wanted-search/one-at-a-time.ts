/**
 * Never runs `run` twice at once. "Get all" (#595) starts a sweep of its own,
 * and one next to the scheduled sweep would search for the same titles. A call
 * during a run is not lost: it becomes one more run after it.
 */
export function oneAtATime(run: () => Promise<void>): () => Promise<void> {
  let isRunning = false;
  let isOwed = false;
  return async () => {
    if (isRunning) {
      isOwed = true;
      return;
    }
    isRunning = true;
    try {
      do {
        isOwed = false;
        await run();
      } while (isOwed);
    } finally {
      isRunning = false;
    }
  };
}
