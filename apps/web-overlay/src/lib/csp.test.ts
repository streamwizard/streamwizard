import { describe, expect, test } from "bun:test";
import {
  CLIP_PLAYER_HOST,
  CLIP_VIDEO_HOST,
  WIDGET_CONNECT_HOSTS,
  WIDGET_IMAGE_HOSTS,
} from "@repo/schemas/widgets/content-hosts";
import { overlayCsp } from "@/lib/csp";

const ORIGINS = { overlayUrl: "https://overlay.test", assetCdnUrl: "https://assets.test", wsServerUrl: "wss://ws.test" };

function directive(policy: string, name: string): string[] {
  return policy.split("; ").find((part) => part.startsWith(`${name} `))?.split(" ") ?? [];
}

describe("overlayCsp", () => {
  test("allows every host the widgets load from", () => {
    const policy = overlayCsp(ORIGINS);
    expect(directive(policy, "img-src")).toEqual(expect.arrayContaining([...WIDGET_IMAGE_HOSTS]));
    expect(directive(policy, "connect-src")).toEqual(expect.arrayContaining([...WIDGET_CONNECT_HOSTS]));
    expect(directive(policy, "media-src")).toContain(CLIP_VIDEO_HOST);
    expect(directive(policy, "frame-src")).toContain(CLIP_PLAYER_HOST);
  });

  test("allows our own services, and leaves out the ones without an address", () => {
    const policy = overlayCsp(ORIGINS);
    for (const origin of Object.values(ORIGINS)) expect(directive(policy, "connect-src")).toContain(origin);
    for (const name of ["font-src", "img-src", "media-src"]) expect(directive(policy, name)).toContain(ORIGINS.assetCdnUrl);
    expect(overlayCsp({ overlayUrl: "", assetCdnUrl: "", wsServerUrl: "" })).not.toContain("  ");
  });
});
