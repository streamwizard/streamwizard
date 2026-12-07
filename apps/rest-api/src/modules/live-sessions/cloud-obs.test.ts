import { describe, expect, it } from "bun:test";
import { cloudObsState } from "@/modules/live-sessions/cloud-obs";

describe("cloudObsState", () => {
  it("maps every obs_instances.status and a missing row", () => {
    expect(cloudObsState(null)).toBe("none");
    expect(cloudObsState("creating")).toBe("starting");
    expect(cloudObsState("running")).toBe("running");
    expect(cloudObsState("stopped")).toBe("off");
    expect(cloudObsState("error")).toBe("off");
  });
});
