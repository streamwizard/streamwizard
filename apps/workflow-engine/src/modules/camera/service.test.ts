import { expect, test } from "bun:test";
import { memoryStore } from "@/modules/limits/test-kit";
import { createCameraService } from "./service";

const USER = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const NODE = "55555555-5555-4555-8555-555555555555";
const KEY = `wf:camera:${USER}:cam-1`;

/** A service on this store: one engine. `send` gives it one sample. */
function engine(store: ReturnType<typeof memoryStore>) {
  const told: string[] = [];
  const service = createCameraService(store, {
    triggers: async (_user, type) => [{ workflow_id: "wf", trigger_type: type, config: {}, version: 1 }],
    channelId: async () => "100",
    queue: async (job) => void told.push(job.event.type),
    sessionEndedAt: async () => null,
    cameraOfSession: async () => null,
  });
  const send = async (kbps: number) => {
    service.handle({ type: "streamwizard.ingest_stats", userId: USER, payload: { session_id: SESSION, node_id: NODE, protocol: "srt", stream_key_id: "cam-1", kbps } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return JSON.parse((await store.get(KEY)) ?? "null");
  };
  return { send, told };
}

test("the copy one engine stores lets the next one go on with an outage", async () => {
  const store = memoryStore();
  const on = await engine(store).send(5000);
  expect(on).toMatchObject({ awaySince: null, sessionId: SESSION });
  expect(await engine(store).send(0)).toMatchObject({ seenAt: on.seenAt, awaySince: on.seenAt, sessionId: SESSION });
});

test("a copy from before the session was stored still counts as a known camera", async () => {
  const store = memoryStore();
  await store.set(KEY, JSON.stringify({ seenAt: Date.now() - 5000, awaySince: null }), "EX", "660");
  const { send, told } = engine(store);
  expect(await send(5000)).toMatchObject({ sessionId: SESSION, toldLost: [], toldLow: [] });
  expect(told).toEqual([]);
});
