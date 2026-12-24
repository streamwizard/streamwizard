import { backgroundJobsSchema, type BackgroundJob } from "@repo/schemas/background-jobs";
import { env } from "@/lib/env";
import { canCallInternal, internalAuthHeader } from "@/lib/internal-auth-header";

/**
 * Which of rest-api's background jobs run in this environment, the off ones
 * first, or null when rest-api can't be asked or doesn't answer. Server-only.
 */
export async function getBackgroundJobs(): Promise<BackgroundJob[] | null> {
  if (!canCallInternal(env.REST_API_INTERNAL_SECRET)) return null;
  try {
    const authorization = (await internalAuthHeader("jobs", env.REST_API_INTERNAL_SECRET))!;
    const res = await fetch(`${env.STREAMWIZARD_API_URL.replace(/\/+$/, "")}/internal/jobs`, {
      headers: { authorization },
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`rest-api answered HTTP ${res.status}`);
    const { jobs } = backgroundJobsSchema.parse(await res.json());
    return [...jobs].sort((a, b) => Number(a.on) - Number(b.on) || a.name.localeCompare(b.name));
  } catch (error) {
    console.warn("[background jobs]", error);
    return null;
  }
}
