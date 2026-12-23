import "server-only";

const HEALTH_TIMEOUT_MS = 3_000;

/** Whether an OBS node is up right now: it answers its own /health. A redirect is no answer. */
export async function nodeAnswers(apiUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${apiUrl.replace(/\/$/, "")}/health`, {
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    return res.ok && (await res.json())?.ok === true;
  } catch {
    return false;
  }
}
