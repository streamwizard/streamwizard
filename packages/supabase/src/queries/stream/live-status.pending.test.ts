import { expect, test } from "bun:test";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { listPendingOnline } from "./live-status";

const kept = (id: string | null, at: string): TestRow => ({
  pending_online_event: id && { id },
  pending_online_at: `2026-10-01T${at}:00.000Z`,
  integrations_twitch: { user_id: `user-${id}` },
});
const client = createTestClient({ broadcaster_live_status: [kept("old", "10:00"), kept("left", "11:30"), kept("new", "11:59"), kept(null, "11:30")] });
const since = new Date("2026-10-01T11:00:00.000Z");

test("listPendingOnline gives every event that isn't too old, or only those that wait for a while", async () => {
  const left = { event: { id: "left" }, userId: "user-left" };
  expect(await listPendingOnline(client, since)).toEqual([left, { event: { id: "new" }, userId: "user-new" }]);
  expect(await listPendingOnline(client, since, new Date("2026-10-01T11:57:00.000Z"))).toEqual([left]);
});
