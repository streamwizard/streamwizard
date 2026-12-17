import { describe, expect, test } from "bun:test";
import type { EventJob } from "@repo/workflows/queues";
import { createWorkflowIntake } from "./intake";

const raid = {
  from_broadcaster_user_id: "300",
  from_broadcaster_user_login: "raider",
  from_broadcaster_user_name: "Raider",
  to_broadcaster_user_id: "100",
  to_broadcaster_user_login: "streamer",
  to_broadcaster_user_name: "Streamer",
  viewers: 7,
};
const USER = "33333333-3333-4333-8333-333333333333";

function harness(types: string[], userId: string | null = USER) {
  const queued: { job: EventJob; jobId: string }[] = [];
  const intake = createWorkflowIntake({
    resolveUserId: async () => userId,
    activeEventTypes: async () => types,
    queue: async (job, jobId) => void queued.push({ job, jobId }),
  });
  const send = (subscriptionType: string, event: unknown = raid) =>
    intake.handleTwitch({ subscriptionType, messageId: "m-1", timestamp: "2026-12-17T20:00:00Z", broadcasterId: "100", event });
  return { send, queued, intake };
}

describe("workflow intake", () => {
  test("queues an event a workflow listens to, with the dedupe job id", async () => {
    const h = harness(["stream.raid"]);
    expect(await h.send("channel.raid")).toBe(true);
    expect(h.queued[0]).toMatchObject({ jobId: "evt_twitch_m-1", job: { userId: USER, chainDepth: 0, test: false, event: { type: "stream.raid" } } });
  });

  test("skips events nobody listens to, unknown users and non-trigger types", async () => {
    expect(await harness(["stream.follow"]).send("channel.raid")).toBe(false);
    expect(await harness(["stream.raid"], null).send("channel.raid")).toBe(false);
    expect(await harness(["stream.raid"]).send("channel.update", {})).toBe(false);
  });

  test("a malformed payload throws instead of starting a run with half the data", async () => {
    await expect(harness(["stream.raid"]).send("channel.raid", { viewers: "lots" })).rejects.toThrow();
  });

  test("a neutral event from rest-api is queued for its channel's owner when a workflow listens", async () => {
    const online = {
      type: "stream.online" as const,
      provider: "twitch" as const,
      id: "online-s1",
      broadcasterId: "100",
      occurredAt: "2026-12-17T20:00:00Z",
      data: { streamId: "s1", title: "Hi", category: "Just Chatting", startedAt: "2026-12-17T20:00:00Z" },
    };
    const listening = harness(["stream.online"]);
    expect(await listening.intake.submit(online)).toBe(true);
    expect(listening.queued[0]?.job).toMatchObject({ userId: USER, event: { type: "stream.online" } });
    expect(await harness(["stream.raid"]).intake.submit(online)).toBe(false);
  });
});
