import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { RELAYED_EVENTS } from "./activity-events";
import { reportVisit } from "./daily-visit";
import { productArea } from "./product-area";

describe("productArea", () => {
  it("names the part of each dashboard page, and nothing else from the address", () => {
    const pages = {
      "/dashboard": "home",
      "/dashboard/overlays/4a1f/edit": "overlays",
      "/dashboard/widgets/4a1f": "widgets",
      "/dashboard/clips/SecretFolder": "clips",
      "/dashboard/folders": "clips",
      "/dashboard/vods/12": "vods",
      "/dashboard/media": "media",
      "/dashboard/workflows/library/some-workflow": "workflows",
      "/dashboard/irl/ingest": "irl",
      "/dashboard/irl/obs": "cloud_obs",
      "/obs-viewer": "cloud_obs",
      "/deck": "deck",
      "/dashboard/settings/account": "settings",
      "/dashboard/upgrade": "upgrade",
      "/dashboard/SecretPage": "other",
      "/dashboard/clipsSecret": "other",
    } as const;
    for (const [path, area] of Object.entries(pages)) {
      expect([path, productArea(path)]).toEqual([path, area]);
      expect(RELAYED_EVENTS.account_active({ area: productArea(path) })).toEqual({ area, days_since_last_visit: null });
    }
  });
});

describe("reportVisit", () => {
  const send = spyOn(globalThis, "fetch").mockImplementation((async () => new Response(null, { status: 204 })) as never);
  afterEach(() => send.mockClear());

  it("reports once a day per account, also in a tab that stays open", () => {
    const monday = new Date("2026-12-21T09:00:00Z");
    reportVisit("user-1", "/deck", monday);
    reportVisit("user-1", "/dashboard/clips", new Date("2026-12-21T23:59:00Z"));
    expect(send).toHaveBeenCalledTimes(1);
    reportVisit("user-1", "/dashboard/clips", new Date("2026-12-22T00:01:00Z"));
    reportVisit("user-2", "/dashboard", new Date("2026-12-22T00:02:00Z"));
    expect(send.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).properties.area)).toEqual(["deck", "clips", "home"]);
    send.mockRestore();
  });
});
