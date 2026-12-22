import { describe, expect, test } from "bun:test";
import { toAgentKeyRow } from "./agent-keys";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const key = {
  id: "aaaaaaaa-0000-4000-8000-000000000001",
  user_id: "bbbbbbbb-0000-4000-8000-000000000002",
  name: "Claude",
  public_id: "0123456789ab",
  created_at: "2026-12-01T12:00:00Z",
  expires_at: "2026-12-22T12:00:01Z",
  revoked_at: null,
  last_used_at: null,
};
const stateOf = (change: Partial<typeof key> | { revoked_at: string }, ownerIsAdmin = true) =>
  toAgentKeyRow({ ...key, ...change }, { owner: "Alex", ownerIsAdmin, now: NOW }).state;

describe("an agent key in the list", () => {
  test("says whether it works, and why not", () => {
    expect(stateOf({})).toBe("works");
    expect(stateOf({ expires_at: "2026-12-22T12:00:00Z" })).toBe("ended");
    expect(stateOf({ revoked_at: "2026-12-20T12:00:00Z" })).toBe("off");
    expect(stateOf({}, false)).toBe("no admin");
  });

  test("shows the part of the key that isn't secret", () => {
    expect(toAgentKeyRow(key, { owner: null, ownerIsAdmin: true, now: NOW })).toMatchObject({
      start: "swcms_0123456789ab",
      owner: null,
    });
  });
});
