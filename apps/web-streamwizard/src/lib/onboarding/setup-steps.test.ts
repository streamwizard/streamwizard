import { describe, expect, it } from "bun:test";
import { buildSetupSteps, nextSetupStep } from "./setup-steps";

describe("buildSetupSteps", () => {
  it("starts with nothing done and the clips as the next step", () => {
    const steps = buildSetupSteps({ clipCount: 0, overlayCount: 0, overlayInObs: false, hasStreamed: false });
    expect(steps.map((s) => s.done)).toEqual([false, false, false, false]);
    expect(nextSetupStep(steps)?.id).toBe("sync-clips");
  });

  it("points at OBS once there is an overlay that never loaded there", () => {
    const steps = buildSetupSteps({ clipCount: 12, overlayCount: 1, overlayInObs: false, hasStreamed: false });
    expect(nextSetupStep(steps)?.id).toBe("add-to-obs");
  });

  it("is finished when every step is", () => {
    const steps = buildSetupSteps({ clipCount: 12, overlayCount: 2, overlayInObs: true, hasStreamed: true });
    expect(nextSetupStep(steps)).toBeNull();
  });

  it("links every step except going live", () => {
    const steps = buildSetupSteps({ clipCount: 0, overlayCount: 0, overlayInObs: false, hasStreamed: false });
    expect(steps.filter((s) => !s.href).map((s) => s.id)).toEqual(["go-live"]);
  });
});
