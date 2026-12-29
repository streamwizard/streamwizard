import { describe, expect, test } from "bun:test";
import { thankRaiders } from "../templates/templates";
import { missingScopesForNode, missingScopesForStep, nodesMissingScopes, scopeSetsFor } from "./scopes";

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

  test("Editors in who can use it needs a permission, other roles have a badge", () => {
    const chat = (roles?: string[]) => ({ type: "twitch.chat_message", config: { command: "!hi", ...(roles && { who: { roles } }) } });
    expect(missingScopesForNode(chat(["moderator", "editor"]), [])).toEqual(["channel:read:editors"]);
    expect(missingScopesForNode(chat(["editor"]), null)).toEqual(["channel:read:editors"]);
    expect(missingScopesForNode(chat(["editor"]), ["channel:read:editors"])).toEqual([]);
    expect(missingScopesForNode(chat(["moderator", "vip"]), [])).toEqual([]);
    expect(missingScopesForNode(chat(), [])).toEqual([]);
    expect(scopeSetsFor(["channel:read:editors"])).toEqual(["role_editors"]);
  });

  test("which scope set to request", () => {
    expect(scopeSetsFor([])).toEqual([]);
    expect(scopeSetsFor(["moderator:manage:shoutouts"])).toEqual(["base"]);
    expect(scopeSetsFor(["channel:read:vips"])).toEqual(["alert_vips"]);
    // Two steps that need different permissions are one trip to Twitch.
    expect(scopeSetsFor(["channel:manage:polls", "moderator:manage:shoutouts", "channel:manage:raids", "channel:manage:polls"])).toEqual(["workflow_polls", "workflow_raids"]);
  });
});
