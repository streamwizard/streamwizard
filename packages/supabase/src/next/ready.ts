import { TtlCache } from "@repo/ttl-cache";
import { pingDatabase } from "../queries/platform/ping";
import { supabaseAdmin } from "./admin";

// What a Next app answers on /api/health/ready: whether it reaches the services
// it can't do without. Docker restarts an app on /api/health, so that one stays
// away from this: a restart doesn't bring a database back.

/** Under the 10 seconds the alert-worker waits for an answer. */
const CHECK_TIMEOUT_MS = 5_000;
/** Anybody can ask, so asking often may not cost a query each time. */
const KEEP_MS = 10_000;

/** Throws, or rejects, when the service doesn't answer as it should. */
export type ServiceCheck = (signal: AbortSignal) => Promise<unknown>;

export interface Readiness {
  ready: boolean;
  /** Per service, whether it answered. */
  checks: Record<string, boolean>;
}

/** Runs all checks at the same time, and remembers the outcome for a moment. The reason of a failure only goes to the log. */
export function createReadyCheck(services: Record<string, ServiceCheck>, { timeoutMs = CHECK_TIMEOUT_MS, now = Date.now } = {}): () => Promise<Readiness> {
  const recent = new TtlCache<Readiness>({ ttlMs: KEEP_MS, maxEntries: 1, now });

  async function answers([name, check]: [string, ServiceCheck]): Promise<[string, boolean]> {
    try {
      await check(AbortSignal.timeout(timeoutMs));
      return [name, true];
    } catch (error) {
      console.warn(`[ready] ${name} didn't answer:`, error instanceof Error ? error.message : error);
      return [name, false];
    }
  }

  async function run(): Promise<Readiness> {
    const checks = Object.fromEntries(await Promise.all(Object.entries(services).map(answers)));
    return { ready: Object.values(checks).every(Boolean), checks };
  }

  return async () => (await recent.fetch("all", run)) ?? run();
}

/** The two services both web-streamwizard and web-admin need. `apiUrl` is where rest-api runs. */
export const createAppReadyCheck = (apiUrl: string): (() => Promise<Readiness>) =>
  createReadyCheck({
    database: (signal) => pingDatabase(supabaseAdmin, signal),
    "rest-api": async (signal) => {
      const res = await fetch(new URL("/health", apiUrl), { signal, cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    },
  });
