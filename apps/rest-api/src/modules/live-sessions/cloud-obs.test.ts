import { describe, expect, it } from "bun:test";
import { cloudObsState } from "@/modules/live-sessions/cloud-obs";

describe("cloudObsState", () => {
  it("maps each obs_instances.status and no rows", () => {
    expect(cloudObsState([])).toBe("none");
    expect(cloudObsState(["creating"])).toBe("starting");
    expect(cloudObsState(["running"])).toBe("running");
    expect(cloudObsState(["stopped"])).toBe("off");
    expect(cloudObsState(["error"])).toBe("off");
  });

  it("takes the most alive of several instances", () => {
    expect(cloudObsState(["stopped", "running"])).toBe("running");
    expect(cloudObsState(["error", "creating"])).toBe("starting");
    expect(cloudObsState(["creating", "running"])).toBe("running");
    expect(cloudObsState(["stopped", "error"])).toBe("off");
  });
});
