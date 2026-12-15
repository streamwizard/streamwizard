import { describe, expect, it } from "bun:test";
import { buildSetupSteps, nextSetupStep, orderStarterTemplates } from "./setup-steps";

const template = (slug: string, render_mode = "obs") => ({ slug, name: slug, description: null, render_mode });

const CATALOG = [
  template("blank"),
  template("starting-soon"),
  template("just-chatting"),
  template("clips-showcase"),
  template("alert-box"),
  template("auto-switcher-monitor", "gps"),
];

describe("orderStarterTemplates", () => {
  it("puts the clip player first when there are clips to play", () => {
    expect(orderStarterTemplates(CATALOG, true).map((t) => t.slug)).toEqual([
      "clips-showcase",
      "starting-soon",
      "just-chatting",
      "alert-box",
    ]);
  });

  it("puts the clip player last when there are no clips yet", () => {
    expect(orderStarterTemplates(CATALOG, false).map((t) => t.slug)).toEqual([
      "starting-soon",
      "just-chatting",
      "alert-box",
      "clips-showcase",
    ]);
  });

  it("never offers the blank canvas or a non-OBS template", () => {
    const slugs = orderStarterTemplates(CATALOG, true).map((t) => t.slug);
    expect(slugs).not.toContain("blank");
    expect(slugs).not.toContain("auto-switcher-monitor");
  });

  it("offers at most four", () => {
    const many = Array.from({ length: 8 }, (_, i) => template(`t${i}`));
    expect(orderStarterTemplates(many, false)).toHaveLength(4);
  });
});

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
