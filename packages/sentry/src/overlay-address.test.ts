import { describe, expect, it } from "bun:test";
import { redactOverlayAddress } from "./overlay-address";

// What generateSlug in @repo/supabase makes: a name, a dash and this.
const SUFFIX = "a1b2c3d4e5f6g7h8";

describe("redactOverlayAddress", () => {
  it("takes the slug out of every address the dashboard makes", () => {
    for (const name of ["starting-soon", "overlay", "a".repeat(48), "scene-2"]) {
      const slug = `${name}-${SUFFIX}`;
      for (const text of [`https://overlay.example.org/${slug}`, `GET /${slug}`, `/${slug}?v=2`, `next=%2F${slug}`, `"/${slug}".`]) {
        const out = redactOverlayAddress(text);
        expect(out).not.toContain(SUFFIX);
        expect(out).toContain("[overlay]");
      }
    }
  });

  it("takes an older slug out after the overlay host", () => {
    for (const host of ["overlay.example.org", "overlay-staging.example.org", "overlay.localhost:3002"]) {
      expect(redactOverlayAddress(`open https://${host}/my-scene-a1b2c3 now`)).toBe(`open https://${host}/[overlay] now`);
    }
  });

  it("leaves other addresses alone", () => {
    for (const text of [
      "https://overlay.example.org/api/overlay/live",
      "https://overlay.example.org/",
      "/dashboard/overlays/3f1c2b9e-5a77-4d0e-9a51-0c6b8d2f4e11/edit",
      "/_next/static/chunks/app-0123456789abcdef.js",
      "GET /dashboard/workflows/[id]",
      "https://api.twitch.tv/helix/channel_points/custom_rewards",
      "no address",
    ]) {
      expect(redactOverlayAddress(text)).toBe(text);
    }
  });
});
