import { describe, expect, test } from "bun:test";
import { canViewChannel } from "./channel-view";
import { DiscordPermission } from "./permissions";

const VIEW = String(DiscordPermission.ViewChannel);
const ADMIN = String(DiscordPermission.Administrator);
const guild = { id: "1", owner_id: "77" };
const role = (id: string, permissions: string) => ({ id, position: 1, managed: false, permissions });
const roles = [role("1", VIEW), role("10", "0"), role("11", "0"), role("12", ADMIN)];
const hidden = { id: "1", type: 0 as const, deny: VIEW };
const sees = (roleIds: string[], permission_overwrites: Parameters<typeof canViewChannel>[1]["permission_overwrites"], more = {}) =>
  canViewChannel({ userId: "5", roleIds }, { permission_overwrites }, { guild, roles, ...more });

describe("canViewChannel", () => {
  test("a channel without rules of its own follows the server", () => {
    expect(sees([], undefined)).toBe(true);
    expect(canViewChannel({ userId: "5", roleIds: [] }, {}, { guild, roles: [role("1", "0")] })).toBe(false);
  });

  test("a private channel is only for who was let in", () => {
    expect(sees(["10"], [hidden])).toBe(false);
    expect(sees(["10"], [hidden, { id: "10", type: 0, allow: VIEW }])).toBe(true);
    expect(sees([], [hidden, { id: "10", type: 0, allow: VIEW }])).toBe(false);
    expect(sees([], [hidden, { id: "5", type: 1, allow: VIEW }])).toBe(true);
  });

  test("one role that may wins from one that may not, and the member's own rule wins from both", () => {
    const both = [{ id: "10", type: 0 as const, deny: VIEW }, { id: "11", type: 0 as const, allow: VIEW }];
    expect(sees(["10", "11"], both)).toBe(true);
    expect(sees(["10", "11"], [...both, { id: "5", type: 1, deny: VIEW }])).toBe(false);
  });

  test("the owner and an administrator see everything", () => {
    expect(canViewChannel({ userId: "77", roleIds: [] }, { permission_overwrites: [hidden] }, { guild, roles })).toBe(true);
    expect(sees(["12"], [hidden])).toBe(true);
  });

  test("without counting Administrator only what was given on purpose is left", () => {
    expect(sees(["12"], [hidden], { withoutAdministrator: true })).toBe(false);
    expect(sees(["12"], [hidden, { id: "5", type: 1, allow: VIEW }], { withoutAdministrator: true })).toBe(true);
    expect(sees(["12"], [], { withoutAdministrator: true })).toBe(true);
  });
});
