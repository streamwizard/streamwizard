import { describe, expect, test } from "bun:test";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import type { EventJob } from "@repo/workflows/queues";
import { createControl } from "./control";
import { parseControlFrame } from "./feed";

const USER = "33333333-3333-4333-8333-333333333333";
const WF = "22222222-2222-4222-8222-222222222222";

describe("control feed", () => {
  test("parses test and changed frames, ignores other types, refuses junk", () => {
    const test = parseControlFrame(JSON.stringify({ userId: USER, type: "workflow.test", payload: { workflowId: WF, event: twitchRaid.sample, source: "try_it" } }));
    expect(test.ok && test.event?.type).toBe("workflow.test");
    expect(parseControlFrame(JSON.stringify({ userId: USER, type: "channel.follow", payload: {} }))).toEqual({ ok: true, event: null });
    expect(parseControlFrame(JSON.stringify({ userId: USER, type: "workflow.test", payload: { workflowId: "nope" } }))).toEqual({ ok: false, reason: "workflow.test" });
    const stats = { session_id: WF, protocol: "swl", kbps: 2500, feed_state: "live" };
    expect(parseControlFrame(JSON.stringify({ userId: USER, type: "streamwizard.ingest_stats", payload: stats }))).toMatchObject({ ok: true, event: { payload: stats } });
    expect(parseControlFrame("{")).toEqual({ ok: false, reason: "invalid_json" });
  });

  test("a test request becomes a test event job for that workflow; a change clears the cache", async () => {
    const queued: { job: EventJob; jobId: string }[] = [];
    const forgotten: string[] = [];
    const cameras: string[] = [];
    const turns: string[] = [];
    const control = createControl({ queueEvent: async (job, jobId) => void queued.push({ job, jobId }), forget: (u, w) => void forgotten.push(`${u}/${w}`), camera: (event) => void cameras.push(event.type), tellTurn: async (user) => void turns.push(user) });
    await control.handle({ type: "workflow.test", userId: USER, payload: { workflowId: WF, event: twitchRaid.sample, source: "try_it" } });
    expect(queued[0]).toEqual({ job: { event: twitchRaid.sample, userId: USER, chainDepth: 0, test: true, workflowId: WF }, jobId: "evt_twitch_sample" });
    await control.handle({ type: "workflow.changed", userId: USER, payload: { workflowId: WF } });
    expect(forgotten).toEqual([`${USER}/${WF}`]);
    await control.handle({ type: "streamwizard.ingest_session_ended", userId: USER, payload: { session_id: WF } });
    expect(cameras).toEqual(["streamwizard.ingest_session_ended"]);
    await control.handle({ type: "queue.turn", userId: USER, payload: {} });
    expect(turns).toEqual([USER]);
    expect(queued).toHaveLength(1);
  });
});
