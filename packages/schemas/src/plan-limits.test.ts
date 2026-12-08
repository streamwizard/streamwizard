import { describe, expect, test } from "bun:test";
import { cloudObsPlanLimitsSchema } from "./plan-limits";

const seeded = {
  fps: 30,
  storage: {},
  vram_mb: 1024,
  shm_size: "1g",
  cpu_quota: 1,
  memory_mb: 2048,
  resolution: "1280x720",
  max_instances: 1,
  config_template: "720p30",
};

describe("cloudObsPlanLimitsSchema", () => {
  test("accepts the seeded cloud_obs limits", () => {
    expect(cloudObsPlanLimitsSchema.safeParse(seeded).success).toBe(true);
  });

  test("refuses limits with a missing or mistyped field", () => {
    const { memory_mb: _, ...missing } = seeded;
    expect(cloudObsPlanLimitsSchema.safeParse(missing).success).toBe(false);
    expect(cloudObsPlanLimitsSchema.safeParse({ ...seeded, cpu_quota: "2" }).success).toBe(false);
    expect(cloudObsPlanLimitsSchema.safeParse({}).success).toBe(false);
  });
});
