import { describe, expect, test } from "bun:test";
import { instanceLimitReached } from "./cloud-obs-access";

const plan = (limits: Record<string, unknown>) => ({ id: "cloud_obs_720p_30", name: "720p", limits });

describe("instanceLimitReached", () => {
  test("has room below the plan's max_instances", () => {
    expect(instanceLimitReached(plan({ max_instances: 1 }), 0)).toBe(false);
    expect(instanceLimitReached(plan({ max_instances: 2 }), 1)).toBe(false);
  });

  test("is reached at and above the plan's max_instances", () => {
    expect(instanceLimitReached(plan({ max_instances: 1 }), 1)).toBe(true);
    expect(instanceLimitReached(plan({ max_instances: 2 }), 3)).toBe(true);
  });

  test("a plan that names no limit, or names one that isn't a number, has room", () => {
    expect(instanceLimitReached(plan({}), 5)).toBe(false);
    expect(instanceLimitReached(plan({ max_instances: "1" }), 5)).toBe(false);
  });

  test("no plan has room: the subscription check refuses the launch instead", () => {
    expect(instanceLimitReached(null, 5)).toBe(false);
  });
});
