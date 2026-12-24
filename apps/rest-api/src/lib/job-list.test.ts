import { describe, expect, it, spyOn } from "bun:test";
import type { Job } from "@/lib/interval-job";
import { jobStatuses, onlyWith, startJobs } from "@/lib/job-list";

const job = (name: string) => {
  const started: string[] = [];
  return { name, started, start: () => void started.push(name), stop: async () => {} } satisfies Job & { started: string[] };
};

describe("the job list", () => {
  it("starts what is on, and names the settings that are still missing", () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    const on = job("always");
    const switchedOn = job("cleanup");
    const jobs = [on, onlyWith(switchedOn, "cleanup", ["REDIS_URL"]), onlyWith(null, "sweep", ["OBS_STORAGE_SWEEP_ENABLED", "PBS_URL"])];

    // A switch that says "false" is off, and a setting that is there isn't named.
    const env = { OBS_STORAGE_SWEEP_ENABLED: "false", PBS_URL: "https://secret.example" } as const;
    expect(startJobs(jobs, env)).toEqual([on, switchedOn]);
    const lines = log.mock.calls.map(([line]) => line);
    log.mockRestore();

    expect([on.started, switchedOn.started]).toEqual([["always"], ["cleanup"]]);
    expect(lines).toEqual(["[always] active", "[cleanup] active", "[sweep] off: needs OBS_STORAGE_SWEEP_ENABLED=true"]);
    expect(jobStatuses(jobs, env)).toEqual([
      { name: "always", on: true, needs: [] },
      { name: "cleanup", on: true, needs: [] },
      { name: "sweep", on: false, needs: ["OBS_STORAGE_SWEEP_ENABLED=true"] },
    ]);
  });

  it("says that Twitch's events need an https address when ours is a local one", () => {
    const jobs = [onlyWith(null, "app-subscriptions", ["STREAMWIZARD_API_URL"])];
    expect(jobStatuses(jobs, { STREAMWIZARD_API_URL: "http://localhost:8000" })).toEqual([
      { name: "app-subscriptions", on: false, needs: ["STREAMWIZARD_API_URL=https://..."] },
    ]);
  });
});
