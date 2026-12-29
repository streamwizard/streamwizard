import { describe, expect, it } from "bun:test";
import { applyClipFilter, getTimeWindowDates } from "./clip-filter";
import { createOverlayPlaylistClipQuery, getOverlayClips } from "./clips";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

describe("a custom time window", () => {
  it("includes the whole last day", () => {
    expect(getTimeWindowDates("custom", { start: "2026-12-01", end: "2026-12-20" })).toEqual({
      start: "2026-12-01T00:00:00.000Z",
      end: "2026-12-20T23:59:59.999Z",
    });
  });

  it("keeps an end that already has a time", () => {
    expect(getTimeWindowDates("custom", { end: "2026-12-20T12:00:00Z" }).end).toBe("2026-12-20T12:00:00.000Z");
  });

  it("leaves out a side that isn't set", () => {
    expect(getTimeWindowDates("custom", { start: "", end: "" })).toEqual({ start: undefined, end: undefined });
  });
});

describe("the editor's preview", () => {
  const filter = {
    gameIds: ["g1"],
    creatorIds: ["c1"],
    isFeaturedOnly: true,
    minViewCount: 5,
    timeWindow: "custom",
    customDateRange: { start: "2026-12-01", end: "2026-12-20" },
    sort: "most_viewed",
  };
  let asked: URL | undefined;
  const client = createClient<Database>("http://db.test", "key", {
    global: {
      fetch: (async (url: string) => {
        asked = new URL(url);
        return Response.json([]);
      }) as unknown as typeof fetch,
    },
  });

  it("asks for the same clips in the same order as the live widget", async () => {
    await applyClipFilter(createOverlayPlaylistClipQuery(client), filter).eq("broadcaster_id", "b1").limit(25);
    const live = asked?.searchParams;
    await getOverlayClips(client, "id", { ...filter, limit: 25, broadcasterTwitchId: "b1" });
    const preview = asked?.searchParams;
    live?.delete("select");
    preview?.delete("select");

    expect([...(preview ?? [])]).toEqual([...(live ?? [])]);
    expect(preview?.getAll("created_at_twitch")).toEqual(["gte.2026-12-01T00:00:00.000Z", "lte.2026-12-20T23:59:59.999Z"]);
    expect(preview?.get("order")).toBe("view_count.desc.nullslast,id.desc");
  });

  it("reads only the clips of the chosen folders", async () => {
    await getOverlayClips(client, "id", { ...filter, limit: 25, broadcasterTwitchId: "b1", clipTwitchIds: ["Clip"] });
    expect(asked?.searchParams.get("twitch_clip_id")).toBe("in.(Clip)");
    expect(asked?.searchParams.has("broadcaster_id")).toBe(false);
  });
});
