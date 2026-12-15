import { describe, expect, it } from "bun:test";
import { buildSetupSteps, completedOnboardingSteps, isStarterLocked, nextSetupStep, pickStarterTemplates } from "./setup-steps";

const template = (slug: string, render_mode = "obs") => ({ slug, name: slug, description: null, render_mode });

const CATALOG = [
  template("blank"),
  template("starting-soon"),
  template("just-chatting"),
  template("clips-showcase"),
  template("alert-box"),
  template("auto-switcher-monitor"),
];

const INVITE = "https://discord.gg/example";
const NOTHING = {
  clipsSynced: false,
  overlayCount: 0,
  overlayInObs: false,
  discordLinked: false,
  discordJoined: false,
  hasStreamed: false,
};

describe("pickStarterTemplates", () => {
  it("leads with the clip player when the streamer has clips", () => {
    expect(pickStarterTemplates(CATALOG, 12).map((t) => t.slug)).toEqual([
      "clips-showcase",
      "starting-soon",
      "just-chatting",
    ]);
  });

  it("puts the clip player last, and locked, when there are no clips to play", () => {
    expect(pickStarterTemplates(CATALOG, 0).map((t) => t.slug)).toEqual([
      "starting-soon",
      "just-chatting",
      "clips-showcase",
    ]);
    expect(isStarterLocked("clips-showcase", 0)).toBe(true);
    expect(isStarterLocked("clips-showcase", 3)).toBe(false);
    expect(isStarterLocked("starting-soon", 0)).toBe(false);
  });

  it("never offers templates that load empty or belong to a paid product", () => {
    const slugs = pickStarterTemplates(CATALOG, 12).map((t) => t.slug);
    for (const slug of ["blank", "alert-box", "auto-switcher-monitor"]) expect(slugs).not.toContain(slug);
  });

  it("skips a starter the catalog doesn't have, or has for another render mode", () => {
    const catalog = [template("starting-soon", "gps"), template("just-chatting")];
    expect(pickStarterTemplates(catalog, 0).map((t) => t.slug)).toEqual(["just-chatting"]);
  });
});

describe("completedOnboardingSteps", () => {
  it("counts only what got done, not what got skipped", () => {
    const done = completedOnboardingSteps({
      clipsSynced: true,
      hasOverlay: false,
      overlayInObs: false,
      discordJoined: true,
    });
    expect([...done]).toEqual(["sync-now", "discord"]);
  });
});

describe("buildSetupSteps", () => {
  it("starts with nothing done and the clips as the next step", () => {
    const steps = buildSetupSteps(NOTHING, INVITE);
    expect(steps.every((s) => !s.done)).toBe(true);
    expect(nextSetupStep(steps)?.id).toBe("sync-clips");
  });

  it("ticks the clips once a sync has run, even when it found none", () => {
    const steps = buildSetupSteps({ ...NOTHING, clipsSynced: true }, INVITE);
    expect(steps.find((s) => s.id === "sync-clips")?.done).toBe(true);
  });

  it("points at OBS once there is an overlay that never loaded there", () => {
    const steps = buildSetupSteps({ ...NOTHING, clipsSynced: true, overlayCount: 1 }, INVITE);
    expect(nextSetupStep(steps)?.id).toBe("add-to-obs");
  });

  it("asks an unlinked account to link Discord first, since joining can only be seen through the link", () => {
    const steps = buildSetupSteps({ ...NOTHING, clipsSynced: true, overlayCount: 1, overlayInObs: true }, INVITE);
    const next = nextSetupStep(steps);
    expect(next?.id).toBe("join-discord");
    expect(next?.href).toBe("/dashboard/settings/integrations");
    expect(next?.external).toBeUndefined();
  });

  it("asks a linked account for the Discord after OBS, as an outside link", () => {
    const steps = buildSetupSteps(
      { ...NOTHING, clipsSynced: true, overlayCount: 1, overlayInObs: true, discordLinked: true },
      INVITE,
    );
    const next = nextSetupStep(steps);
    expect(next?.id).toBe("join-discord");
    expect(next?.href).toBe(INVITE);
    expect(next?.external).toBe(true);
  });

  it("is finished when every step is", () => {
    const steps = buildSetupSteps(
      {
        clipsSynced: true,
        overlayCount: 2,
        overlayInObs: true,
        discordLinked: true,
        discordJoined: true,
        hasStreamed: true,
      },
      INVITE,
    );
    expect(nextSetupStep(steps)).toBeNull();
  });
});
