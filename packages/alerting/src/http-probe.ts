import type { ProbeResult } from "./types";

// One HTTP GET against a probe target, scored by its status.

export interface ProbeTarget {
  id: string;
  url: string;
  /** Any HTTP status below this counts as reachable (Supabase REST answers
   * 401 without a key — still proof the service is up). */
  okBelowStatus?: number;
  /** Only this exact status counts as up. For endpoints that must refuse an
   * anonymous caller, like NetBird's /api/mcp (401). */
  expectStatus?: number;
  /** "manual" = a redirect is not followed and its 3xx is the result.
   * Default: follow. */
  redirect?: "manual";
  /** The answer is JSON with a `ready` flag: is the service connected to what it depends on? */
  saysReady?: boolean;
}

/** The `ready` flag of a health answer; undefined when it has none. */
async function readReady(res: Response): Promise<boolean | undefined> {
  const body: unknown = await res.json().catch(() => null);
  const ready = typeof body === "object" && body !== null && "ready" in body ? body.ready : undefined;
  return typeof ready === "boolean" ? ready : undefined;
}

export async function probeHttp(target: ProbeTarget, timeoutMs: number): Promise<ProbeResult> {
  const started = performance.now();
  try {
    const res = await fetch(target.url, {
      method: "GET",
      redirect: target.redirect ?? "follow",
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    const ok = target.expectStatus
      ? res.status === target.expectStatus
      : target.okBelowStatus
        ? res.status < target.okBelowStatus
        : res.ok;
    const ready = ok && target.saysReady ? await readReady(res) : undefined;
    return { id: target.id, ok, ready, statusCode: res.status, latencyMs: performance.now() - started };
  } catch (err) {
    return {
      id: target.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      latencyMs: performance.now() - started,
    };
  }
}
