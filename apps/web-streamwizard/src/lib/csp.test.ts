import { describe, expect, test } from "bun:test";
import {
  CLIP_PLAYER_HOST,
  CLIP_VIDEO_HOST,
  WIDGET_CONNECT_HOSTS,
  WIDGET_IMAGE_HOSTS,
} from "@repo/schemas/widgets/content-hosts";
import { buildCsp } from "@/lib/csp";

function directive(policy: string, name: string): string[] {
  return policy.split("; ").find((part) => part.startsWith(`${name} `))?.split(" ") ?? [];
}

describe("buildCsp", () => {
  test("allows every host the widgets load from, so the editor shows what the stream shows", () => {
    const policy = buildCsp("nonce");
    expect(directive(policy, "img-src")).toEqual(expect.arrayContaining([...WIDGET_IMAGE_HOSTS]));
    expect(directive(policy, "connect-src")).toEqual(expect.arrayContaining([...WIDGET_CONNECT_HOSTS]));
    expect(directive(policy, "media-src")).toContain(CLIP_VIDEO_HOST);
    expect(directive(policy, "frame-src")).toContain(CLIP_PLAYER_HOST);
  });

  test("allows the icons of Discord servers, and nothing else from Discord", () => {
    const policy = buildCsp("nonce");
    expect(directive(policy, "img-src")).toContain("https://cdn.discordapp.com");
    expect(policy.match(/discord[\w.]*/g)).toEqual(["discordapp.com"]);
  });
});
