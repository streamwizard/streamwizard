import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import { readDefinition } from "@repo/workflows/definition/migrate";
import { type StepJob, StepJobSchema } from "@repo/workflows/queues";
import { getHandler } from "@/modules/steps/registry";
import { httpError, servicesWith } from "@/modules/steps/twitch/test-kit";
import { createExecutor } from "./executor";

/* Twitch cooldowns through the real executor and handlers, on a simulated clock. */

const START = Date.parse("2026-12-21T20:00:00Z");
const ID = "11111111-1111-4111-8111-111111111111";

afterEach(() => {
  setSystemTime();
});

/** A cooldown 429: plenty of general requests left, whose bucket is full again in a second. */
const cooldown = () => httpError(429, { headers: { "ratelimit-remaining": "798", "ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 1) } });

/** Runs one step and then a chat message, following every job it queues until the run ends. */
async function drive(step: { type: string; config: Record<string, unknown> }, twitch: Record<string, unknown>) {
  setSystemTime(new Date(START));
  const definition = readDefinition({
    schemaVersion: 1,
    nodes: [
      { id: "t", type: "twitch.raid", config: {} },
      { id: "a", ...step },
      { id: "after", type: "twitch.send_chat", config: { message: "hi" } },
    ],
    edges: [
      { from: "t", to: "a", kind: "next" },
      { from: "a", to: "after", kind: "next" },
    ],
  });
  const log: string[] = [];
  let status = "";
  let next: StepJob | null = StepJobSchema.parse({ runId: ID, workflowId: ID, userId: ID, version: 1, trigger: "twitch.raid", nodeId: "a", seq: 1, chainDepth: 0, test: false, event: twitchRaid.sample, outputs: {} });
  const executor = createExecutor({
    workflow: async () => ({ id: ID, user_id: ID, enabled: true, current_version: 1 }),
    definition: async () => ({ ok: true, definition }),
    handler: getHandler,
    mediaUrl: () => null,
    maxSteps: async () => 20,
    waits: { idFor: () => "", create: async () => {}, keepJob: async () => {}, claimTimeout: async () => true, linkedViewer: async () => null },
    stepResults: { get: async () => null, save: async () => {} },
    logStep: async (line) => void log.push(`${line.nodeId} ${line.outcome}: ${line.message}`),
    finishRun: async (_id, finished) => void (status = finished),
    enqueue: async (job, { delayMs }) => {
      setSystemTime(new Date(Date.now() + delayMs));
      next = job;
    },
    hasProduct: async () => true,
    grantedScopes: async () => ["user:write:chat", "moderator:manage:shoutouts", "channel:edit:commercial", "channel:manage:ads"],
    notify: () => {},
    counts: { ran: () => {}, step: () => {}, skipped: () => {} },
    services: servicesWith({ chat: { sendMessage: async () => ({ data: [{ message_id: "m", is_sent: true }] }), ...(twitch.chat as object) }, ads: twitch.ads }),
  });
  while (next) {
    const job: StepJob = next;
    next = null;
    await executor.run(job, false);
  }
  return { log, status, minutes: (Date.now() - START) / 60_000 };
}

describe("Twitch cooldowns", () => {
  /** Shoutouts that Twitch takes only once `minutes` have passed. */
  function shoutouts(minutes: number) {
    const calls: number[] = [];
    const sendShoutout = async () => {
      calls.push((Date.now() - START) / 60_000);
      if (Date.now() < START + minutes * 60_000) throw cooldown();
    };
    return { calls, twitch: { chat: { sendShoutout } } };
  }
  const shoutout = { type: "twitch.shoutout", config: { userId: "67890" } };

  test("a shoutout two minutes too soon tries again once, then the run goes on", async () => {
    const { calls, twitch } = shoutouts(2);
    const run = await drive(shoutout, twitch);
    expect(calls).toEqual([0, 2]);
    expect(run).toMatchObject({ status: "succeeded", minutes: 2 });
    expect(run.log).toEqual(["a rescheduled: Too soon for another shoutout. Trying again in 2 minutes.", "a ok: Gave a shoutout", "after ok: Sent a chat message"]);
  });

  test("the same channel again within the hour is skipped after a few tries, and the run goes on", async () => {
    const { calls, twitch } = shoutouts(60);
    const run = await drive(shoutout, twitch);
    expect(calls).toEqual([0, 2, 4, 6]);
    expect(run.status).toBe("succeeded");
    expect(run.log.slice(-2)).toEqual([
      "a skipped: Twitch wouldn't take the shoutout yet: it allows one every 2 minutes, and the same channel once an hour.",
      "after ok: Sent a chat message",
    ]);
  });

  test("no snoozes left and an ad too soon are skipped at once", async () => {
    let calls = 0;
    const refuse = async () => {
      calls++;
      throw cooldown();
    };
    const ads = { snoozeNextAd: refuse, startCommercial: refuse };
    const snooze = await drive({ type: "twitch.snooze_ad", config: {} }, { ads });
    expect(snooze).toMatchObject({ status: "succeeded", minutes: 0 });
    expect(snooze.log[0]).toBe("a skipped: You have no ad snoozes left.");
    const ad = await drive({ type: "twitch.run_ad", config: { seconds: "60" } }, { ads });
    expect(ad).toMatchObject({ status: "succeeded", minutes: 0 });
    expect(ad.log[0]).toBe("a skipped: Twitch didn't run the ad: the last ad break was too recent.");
    expect(calls).toBe(2);
  });
});
