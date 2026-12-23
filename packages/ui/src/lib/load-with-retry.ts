/**
 * Loading for pages nobody is there to refresh: an overlay in OBS stays open
 * for a whole stream, so a load that fails once has to be tried again until it
 * works.
 */

/** The first wait, doubled after every failure up to the cap. */
const FIRST_WAIT_MS = 2_000;
const MAX_WAIT_MS = 60_000;

/** What a 429 without a Retry-After waits: our own limits count per minute. */
const RATE_LIMITED_WAIT_MS = 60_000;

/** Any other 4xx (a missing scene, a refused token) rarely changes by itself, so it is asked less often. */
const REFUSED_WAIT_MS = 2 * 60_000;

/** A Retry-After longer than this is not worth honouring on a live stream. */
const MAX_RETRY_AFTER_MS = 10 * 60_000;

/** A request that hangs counts as failed after this long. */
const REQUEST_TIMEOUT_MS = 30_000;

/** A failed load that says how long to leave the server alone. */
export class LoadError extends Error {
  constructor(
    message: string,
    /** The next try waits at least this long. */
    readonly minWaitMs = 0,
  ) {
    super(message);
    this.name = "LoadError";
  }
}

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : null;
}

function minWaitFor(res: Response): number {
  const asked = retryAfterMs(res.headers.get("Retry-After"));
  if (asked !== null) return asked;
  if (res.status === 429) return RATE_LIMITED_WAIT_MS;
  const refused = res.status >= 400 && res.status < 500 && res.status !== 408;
  return refused ? REFUSED_WAIT_MS : 0;
}

/** `fetch` that throws a LoadError on an error status and gives up on a request that hangs. */
export async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...init });
  if (!res.ok) throw new LoadError(`${url} answered ${res.status}`, minWaitFor(res));
  return res;
}

/**
 * How long to wait after `failures` failures in a row. Doubles up to a minute,
 * with jitter so overlays that failed together don't come back together.
 */
export function retryDelayMs(failures: number, error?: unknown, random: () => number = Math.random): number {
  const backoff = Math.min(MAX_WAIT_MS, FIRST_WAIT_MS * 2 ** Math.max(0, failures - 1));
  const minWait = error instanceof LoadError ? error.minWaitMs : 0;
  return Math.round(Math.max(backoff * (0.5 + random() / 2), minWait * (1 + random() / 4)));
}

interface LoadWithRetryOptions<T> {
  /** Names the load in the console, e.g. `poll`. */
  label: string;
  onLoaded: (value: T) => void;
  /** Called after each failure; the next try is already scheduled. */
  onFailed?: (error: unknown) => void;
}

/**
 * Runs `load` until it succeeds once, waiting longer after each failure.
 * Returns a cancel function, which fits an effect's cleanup.
 */
export function loadWithRetry<T>(
  load: () => Promise<T>,
  { label, onLoaded, onFailed }: LoadWithRetryOptions<T>,
): () => void {
  let cancelled = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const attempt = async () => {
    let value: T;
    try {
      value = await load();
    } catch (error) {
      if (cancelled) return;
      failures += 1;
      const wait = retryDelayMs(failures, error);
      timer = setTimeout(() => void attempt(), wait);
      // One warning per outage: warnings are forwarded and metered.
      const log = failures === 1 ? console.warn : console.debug;
      log(`[${label}] load failed, trying again in ${Math.round(wait / 1000)}s`, error);
      onFailed?.(error);
      return;
    }
    if (!cancelled) onLoaded(value);
  };
  void attempt();

  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
