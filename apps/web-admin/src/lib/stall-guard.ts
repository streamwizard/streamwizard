/** Nothing moved for too long. */
export class StalledError extends Error {}

/**
 * Runs a job that reports signs of life through `alive`, and rejects when it
 * goes quiet for `ms` or when `signal` aborts, whether or not the job itself
 * can be stopped. The signal it hands the job aborts at the same moment.
 */
export async function untilStalled<T>(
  job: (alive: () => void, signal: AbortSignal) => Promise<T>,
  { ms, signal }: { ms: number; signal: AbortSignal },
): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(new StalledError("stalled")), ms);
  };
  const cancel = () => stop.abort(signal.reason);
  const stopped = new Promise<never>((_, reject) => {
    stop.signal.addEventListener("abort", () => reject(stop.signal.reason), { once: true });
  });
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  alive();
  try {
    return await Promise.race([stopped, job(alive, stop.signal)]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}
