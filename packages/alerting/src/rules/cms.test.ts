import { describe, expect, test } from "bun:test";
import { getRuleCatalog } from "../rules";
import { schedulerSilentBreaches } from "./cms";

const NOW = Date.parse("2026-11-03T09:12:00Z");
const run = (minutesAgo: number, job = "cms-scheduler") => ({
  tagValue: job,
  lastSeen: new Date(NOW - minutesAgo * 60_000).toISOString(),
});

describe("cms.scheduler_silent", () => {
  test("fires once the scheduler hasn't finished a run for five minutes", () => {
    const [breach, ...rest] = schedulerSilentBreaches([run(12)], NOW, 5);
    expect(rest).toEqual([]);
    expect(breach).toMatchObject({ entityId: "", severity: "crit", value: 720 });
    expect(breach?.message).toContain("12m");
    expect(schedulerSilentBreaches([run(5)], NOW, 5)).toHaveLength(1);
  });

  test("stays quiet while it runs, however busy one run is", () => {
    expect(schedulerSilentBreaches([run(0.5)], NOW, 5)).toEqual([]);
    expect(schedulerSilentBreaches([run(4)], NOW, 5)).toEqual([]);
  });

  test("another job's runs don't count for or against it", () => {
    expect(schedulerSilentBreaches([run(30, "other"), run(1)], NOW, 5)).toEqual([]);
    expect(schedulerSilentBreaches([run(1, "other"), run(30)], NOW, 5)).toHaveLength(1);
  });

  test("an environment that never ran it isn't an outage", () => {
    expect(schedulerSilentBreaches([], NOW, 5)).toEqual([]);
    expect(schedulerSilentBreaches([{ tagValue: "cms-scheduler", lastSeen: "" }], NOW, 5)).toEqual([]);
  });

  test("ships in the catalog with five minutes as its default", () => {
    expect(getRuleCatalog().find((rule) => rule.id === "cms.scheduler_silent")).toMatchObject({
      group: "Blog and guides",
      defaultEnabled: true,
      defaultEnvs: ["prod", "staging"],
      crit: { default: 5 },
    });
  });
});
