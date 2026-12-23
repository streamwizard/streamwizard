import { describe, expect, test } from "bun:test";
import { thankRaiders } from "../templates/templates";
import { missingScopesForStep, nodesMissingScopes, scopeSetsFor } from "./scopes";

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
    expect(scopeSetsFor([])).toEqual([]);
    expect(scopeSetsFor(["moderator:manage:shoutouts"])).toEqual(["base"]);
    expect(scopeSetsFor(["channel:read:vips"])).toEqual(["alert_vips"]);
    // Two steps that need different permissions are one trip to Twitch.
    expect(scopeSetsFor(["channel:manage:polls", "moderator:manage:shoutouts", "channel:manage:raids", "channel:manage:polls"])).toEqual(["workflow_polls", "workflow_raids"]);
  });
});
