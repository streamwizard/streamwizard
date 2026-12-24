import type { BackgroundJob } from "@repo/schemas/background-jobs";
import type { Job } from "@/lib/interval-job";
import type { Env } from "@/schemas/env";

type Setting = keyof Env;

/** A job that is off, and the settings it runs with. */
interface OffJob {
  name: string;
  settings: readonly Setting[];
}

/** A job that only runs with `settings`; its file exports null without them. */
export function onlyWith<T extends Job>(job: T | null, name: string, settings: readonly Setting[]): T | OffJob {
  return job ?? { name, settings };
}

/**
 * What isn't set yet, by name. A setting that ends in _ENABLED is a switch and
 * has to be "true". Our own address is always set, but Twitch only sends events
 * to one with https.
 */
function missing(settings: readonly Setting[], env: Partial<Env>): string[] {
  return settings.flatMap((setting) => {
    if (setting === "STREAMWIZARD_API_URL") return env[setting]?.startsWith("https://") ? [] : [`${setting}=https://...`];
    if (setting.endsWith("_ENABLED")) return env[setting] === "true" ? [] : [`${setting}=true`];
    return env[setting] ? [] : [setting];
  });
}

/** Starts the jobs that are on and writes one line about every job: on, or off and what it needs. Returns the ones that run. */
export function startJobs(jobs: readonly (Job | OffJob)[], env: Partial<Env>): Job[] {
  const running: Job[] = [];
  for (const job of jobs) {
    if ("settings" in job) {
      console.log(`[${job.name}] off: needs ${missing(job.settings, env).join(", ")}`);
      continue;
    }
    job.start();
    running.push(job);
    console.log(`[${job.name}] active`);
  }
  return running;
}

/** The same list for web-admin. */
export function jobStatuses(jobs: readonly (Job | OffJob)[], env: Partial<Env>): BackgroundJob[] {
  return jobs.map((job) =>
    "settings" in job ? { name: job.name, on: false, needs: missing(job.settings, env) } : { name: job.name, on: true, needs: [] },
  );
}
