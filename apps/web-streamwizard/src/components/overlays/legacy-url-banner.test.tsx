import { afterAll, expect, mock, setSystemTime, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

let slugs: string[] = [];
const realServer = { ...(await import("@repo/supabase/next/server")) };
const realOverlays = { ...(await import("@repo/supabase/queries/overlays/overlays")) };
mock.module("@repo/supabase/next/server", () => ({ ...realServer, createClient: async () => ({}) }));
mock.module("@repo/supabase/queries/overlays/overlays", () => ({
  ...realOverlays,
  getOverlaySceneSlugs: async () => ({ data: slugs.map((slug) => ({ slug })), error: null }),
}));
const { LegacyOverlayUrlBanner } = await import("./legacy-url-banner");

afterAll(() => {
  setSystemTime();
  mock.module("@repo/supabase/next/server", () => realServer);
  mock.module("@repo/supabase/queries/overlays/overlays", () => realOverlays);
});

test("counts the overlays with an old URL, one or more", async () => {
  setSystemTime(new Date("2026-12-31T00:00:00Z"));
  const draw = async (...stored: string[]) => {
    slugs = stored;
    return renderToStaticMarkup(await LegacyOverlayUrlBanner({ userId: "user-1" }));
  };
  const current = "starting-soon-abcdefgh12345678";

  expect(await draw(current)).toBe("");
  expect(await draw(current, "old-abc123")).toContain("1 overlay still uses an old URL");
  expect(await draw("old-abc123", "older-abc123")).toContain("2 overlays still use an old URL");
});
