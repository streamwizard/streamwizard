import { describe, expect, it, mock } from "bun:test";

// Same process-wide mock shape as the other rest-api tests.
const reported: { context: string; extra?: Record<string, unknown> }[] = [];
mock.module("@repo/sentry", () => ({
  reportError: (_error: unknown, context: string, extra?: Record<string, unknown>) => {
    reported.push({ context, extra });
  },
}));
// No YOUTUBE_* here, so the live instance stays off.
mock.module("@/env", () => ({ env: {} }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const { createSocialStatsSync, socialStatsSync } = await import("@/modules/social-stats/jobs");

describe("createSocialStatsSync", () => {
  it("is off without credentials", () => {
    expect(socialStatsSync).toBeNull();
  });

  it("keeps going when one platform fails", async () => {
    const ran: string[] = [];
    const sync = createSocialStatsSync({
      platforms: [
        { platform: "youtube", run: async () => { throw new Error("boom"); } },
        { platform: "tiktok", run: async () => { ran.push("tiktok"); return "ok"; } },
      ],
    });
    await sync.sync();
    expect(ran).toEqual(["tiktok"]);
    expect(reported.at(-1)).toEqual({ context: "social-stats.sync", extra: { platform: "youtube" } });
  });

  it("shares a pass that is already running", async () => {
    let runs = 0;
    const sync = createSocialStatsSync({ platforms: [{ platform: "youtube", run: async () => { runs++; return "ok"; } }] });
    await Promise.all([sync.sync(), sync.sync()]);
    expect(runs).toBe(1);
  });
});
