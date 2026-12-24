import { describe, expect, test } from "bun:test";
import { WIDGET_CONNECT_HOSTS, WIDGET_IMAGE_HOSTS } from "@repo/schemas/widgets/content-hosts";
import { buildCsp } from "@/lib/csp";

function directive(policy: string, name: string): string[] {
  return policy.split("; ").find((part) => part.startsWith(`${name} `))?.split(" ") ?? [];
}

describe("buildCsp", () => {
  test("allows every host a custom widget loads from, so its review preview shows what the stream shows", () => {
    const policy = buildCsp("nonce");
    expect(directive(policy, "img-src")).toEqual(expect.arrayContaining([...WIDGET_IMAGE_HOSTS]));
    expect(directive(policy, "connect-src")).toEqual(expect.arrayContaining([...WIDGET_CONNECT_HOSTS]));
  });
});
