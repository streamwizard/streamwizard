import { describe, expect, it, mock } from "bun:test";

mock.module("@/lib/env", () => ({ env: { NEXT_PUBLIC_OVERLAY_URL: "https://overlay.example" } }));

const { obsDragUrl } = await import("./overlay-url");

describe("obsDragUrl", () => {
  it("adds OBS's name and size hints to the overlay link", () => {
    const url = new URL(obsDragUrl({ slug: "just-chatting-abc", name: "Just chatting", width: 1920, height: 1080 }));
    expect(url.origin + url.pathname).toBe("https://overlay.example/just-chatting-abc");
    expect(url.searchParams.get("layer-name")).toBe("Just chatting");
    expect(url.searchParams.get("layer-width")).toBe("1920");
    expect(url.searchParams.get("layer-height")).toBe("1080");
    expect(url.search).toContain("layer-name=Just%20chatting");
  });
});
