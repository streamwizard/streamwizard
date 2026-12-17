import { describe, expect, test } from "bun:test";
import { thankRaiders } from "../templates/templates";
import { missingScopesForStep, nodesMissingScopes, scopeSetFor } from "./scopes";

describe("workflow scopes", () => {
  test("missing scopes per step", () => {
    expect(missingScopesForStep("twitch.shoutout", ["user:write:chat"])).toEqual(["moderator:manage:shoutouts"]);
    expect(missingScopesForStep("twitch.shoutout", null)).toEqual([]);
    expect(missingScopesForStep("flow.wait", [])).toEqual([]);
  });

  test("nodes that need a reconnect", () => {
    const def = thankRaiders.build({ overlayItemId: null });
    expect(nodesMissingScopes(def, ["user:write:chat"])).toEqual(["shoutout"]);
  });

  test("which scope set to request", () => {
    expect(scopeSetFor(["moderator:manage:shoutouts"])).toBe("base");
    expect(scopeSetFor(["channel:read:vips"])).toBe("alert_vips");
  });
});
