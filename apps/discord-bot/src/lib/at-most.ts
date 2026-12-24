/**
 * Makes a function that runs work, at most `max` at the same time. The rest
 * waits in line. For what has to be done for many servers or people, where all
 * at once is too much for Discord or for the bot itself.
 */
export function atMost(max: number): <T>(work: () => Promise<T>) => Promise<T> {
  const line: (() => void)[] = [];
  let running = 0;
  return async (work) => {
    if (running < max) running++;
    else await new Promise<void>((resolve) => line.push(resolve));
    try {
      return await work();
    } finally {
      // The next one takes over this place, so the count stays right.
      const next = line.shift();
      if (next) next();
      else running--;
    }
  };
}
