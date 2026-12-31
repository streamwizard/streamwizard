import { describe, expect, test } from "bun:test";
import { memberJoined } from "./events/discord";
import { storedEvent, stepRunDetail } from "./run-detail";

const rolesNamed = (count: number, name: string) => Array.from({ length: count }, (_, i) => ({ id: `14000000000000${String(i).padStart(5, "0")}`, name: `${name}${i}` }));
/** What a value takes in the database: up to 1.3 times its JSON in UTF-8. */
const stored = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) * 1.3;

describe("stepRunDetail", () => {
  test("nothing to keep is null, a note is kept by itself", () => {
    expect(stepRunDetail(undefined, undefined)).toBeNull();
    expect(stepRunDetail({}, undefined)).toBeNull();
    expect(stepRunDetail({}, "state_limit")).toEqual({ note: "state_limit" });
  });

  test("roles are counted in bytes: Japanese names take three each", () => {
    const few = { name: "Yuki", roles: rolesNamed(50, "配信者のロール名前長") };
    expect(stepRunDetail(few, undefined)).toEqual({ outputs: few });
    const many = { name: "Yuki", roles: rolesNamed(100, "配信者のロール名前長") };
    expect(JSON.stringify(many).length).toBeLessThan(6000);
    expect(stored(many)).toBeGreaterThan(8192);
    expect(stepRunDetail(many, undefined)).toBeNull();
    expect(stepRunDetail(many, "state_limit")).toEqual({ note: "state_limit" });
  });
});

describe("storedEvent", () => {
  const joined = (count: number, name: string) =>
    memberJoined({
      broadcasterId: "12345",
      server: { id: "100000000000000001", name: "Server" },
      member: { id: "200000000000000002", name: "Yuki", isBoosting: true, roles: rolesNamed(count, name) },
      at: new Date("2026-12-31T12:00:00Z"),
    });

  test("an event that fits stays as it is, with all its roles", () => {
    const event = joined(100, "Community member ");
    expect(storedEvent(event)).toBe(event);
  });

  test("one with too many roles goes without them, not with a part of them", () => {
    for (const event of [joined(250, "配信者のロール名前長".repeat(9)), joined(250, "Community member ")]) {
      expect(stored(event)).toBeGreaterThan(16_384);
      const kept = storedEvent(event);
      expect(kept).toMatchObject({ id: event.id, type: event.type, data: { member: { id: "200000000000000002", name: "Yuki", isBoosting: true } } });
      expect(kept.data).not.toHaveProperty("member.roles");
      expect(stored(kept)).toBeLessThan(16_384);
      // The event itself keeps them, for the run that starts now.
      expect(event.data).toHaveProperty("member.roles");
    }
  });
});
