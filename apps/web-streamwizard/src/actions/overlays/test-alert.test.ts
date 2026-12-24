import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { DEMO_EVENT_TYPES } from "@repo/schemas/widgets/demo-events";
import * as wsClient from "@repo/ws-client";
import * as auth from "@/lib/auth";

// What the test panel offers and what this action sends on come from the same list.

const USER = "11111111-0000-4000-8000-000000000051";
const signedIn = spyOn(auth, "tryAuthContext");
const broadcast = spyOn(wsClient, "broadcastToUser");
afterAll(() => mock.restore());

const { sendTestEventToOverlay } = await import("./test-alert");

beforeEach(() => {
  signedIn.mockReset().mockResolvedValue({ user: { id: USER } } as never);
  broadcast.mockReset().mockResolvedValue({ ok: true, delivered: true } as never);
});

test("sends every event the panel offers to the streamer's own overlays", async () => {
  for (const type of DEMO_EVENT_TYPES) expect({ type, ...(await sendTestEventToOverlay(type)) }).toEqual({ type, ok: true });
  expect(broadcast.mock.calls.map(([userId, type]) => ({ userId, type }))).toEqual(
    DEMO_EVENT_TYPES.map((type) => ({ userId: USER, type })),
  );
});

test("refuses an event no widget gets, and one the auto switcher acts on", async () => {
  for (const type of ["stream.online", "stream.offline", "channel.subscription.end", "streamwizard.auto_switcher_config", "constructor"]) {
    expect({ type, ...(await sendTestEventToOverlay(type)) }).toEqual({ type, ok: false, error: "Unknown event type" });
  }
  expect(broadcast).not.toHaveBeenCalled();
});

test("sends nothing for someone who isn't signed in", async () => {
  signedIn.mockResolvedValue(null);
  expect((await sendTestEventToOverlay("channel.follow")).ok).toBe(false);
  expect(broadcast).not.toHaveBeenCalled();
});
