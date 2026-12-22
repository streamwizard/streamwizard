import { beforeEach, describe, expect, it, mock } from "bun:test";

// Same process-wide mock shape as the other rest-api tests.
let reported: unknown[] = [];
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (_error: unknown, tag: string, context: unknown) => {
    reported.push([tag, context]);
  },
}));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const { createEndedPreviewLinksSweeper } = await import("@/modules/cms/ended-preview-links");

const NOW = Date.parse("2026-12-31T03:00:00Z");

beforeEach(() => {
  reported = [];
});

describe("ended preview links", () => {
  it("keeps editor links for a day after they ended and shared ones for 30", async () => {
    const asked: [string, string][] = [];
    const sweeper = createEndedPreviewLinksSweeper({
      deleteEnded: async (purpose, endedBefore) => {
        asked.push([purpose, endedBefore.toISOString()]);
        return asked.length;
      },
      now: () => NOW,
    });
    expect(await sweeper.sweep()).toEqual({ editor: 1, share: 2 });
    expect(asked).toEqual([
      ["editor", "2026-12-30T03:00:00.000Z"],
      ["share", "2026-12-01T03:00:00.000Z"],
    ]);
  });

  it("goes on with the other kind when one fails, and reports it", async () => {
    const sweeper = createEndedPreviewLinksSweeper({
      deleteEnded: async (purpose) => {
        if (purpose === "editor") throw new Error("database down");
        return 4;
      },
      now: () => NOW,
    });
    expect(await sweeper.sweep()).toEqual({ editor: 0, share: 4 });
    expect(reported).toEqual([["cms-preview-links.sweep", { purpose: "editor" }]]);
  });
});
