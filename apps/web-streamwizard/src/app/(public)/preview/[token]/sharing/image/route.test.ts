import { afterAll, describe, expect, it, spyOn } from "bun:test";
import * as og from "@/lib/cms/og";
import * as preview from "@/lib/cms/preview";
import { GET } from "./route";

const load = spyOn(preview, "loadSharing");
const draw = spyOn(og, "drawShareCard").mockImplementation((async () => new Response("png", {
  headers: { "cache-control": "public, immutable, no-transform, max-age=31536000" },
})) as never);
afterAll(() => {
  load.mockRestore();
  draw.mockRestore();
});

const get = () => GET(new Request("http://localhost/"), { params: Promise.resolve({ token: "A".repeat(43) }) });

describe("a draft's share card", () => {
  it("is drawn from the draft and never kept", async () => {
    const row = { title: "Draft" };
    load.mockResolvedValue({ state: "active", row } as never);
    const response = await get();
    expect(await response.text()).toBe("png");
    expect(draw).toHaveBeenCalledWith(row as never);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it.each(["missing", "expired", "revoked"] as const)("is gone when the link is %s", async (state) => {
    draw.mockClear();
    load.mockResolvedValue({ state, purpose: "share" });
    expect((await get()).status).toBe(404);
    expect(draw).not.toHaveBeenCalled();
  });
});
