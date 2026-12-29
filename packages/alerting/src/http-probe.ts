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

/** What a health answer says about the service: nothing when it isn't JSON, or can't be read. */
async function readAnswer(res: Response): Promise<Pick<ProbeResult, "ready" | "unreachable" | "commit">> {
  if (!res.headers.get("content-type")?.includes("json")) return {};
  const body: unknown = await res.json().catch(() => null);
  if (typeof body !== "object" || body === null) return {};
  const ready = "ready" in body && typeof body.ready === "boolean" ? body.ready : undefined;
  const checks: object = "checks" in body && typeof body.checks === "object" && body.checks !== null ? body.checks : {};
  const unreachable = Object.entries(checks).flatMap(([service, answered]) => (answered === false ? [service] : []));
  // "unknown" for an app that wasn't built as an image.
  const commit = "commit" in body && typeof body.commit === "string" && /^[0-9a-f]{40}$/.test(body.commit) ? body.commit : undefined;
  return { ready, unreachable, commit };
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
    const { ready, unreachable, commit } = ok ? await readAnswer(res) : {};
    return { id: target.id, ok, ...(target.saysReady && { ready, unreachable }), commit, statusCode: res.status, latencyMs: performance.now() - started };
  } catch (err) {
    return {
      id: target.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      latencyMs: performance.now() - started,
    };
  }
}
