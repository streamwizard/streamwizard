import { afterAll, expect, setSystemTime, test } from "bun:test";
import { memoryStore } from "@/modules/limits/test-kit";
import { createCameraService } from "./service";

const USER = "33333333-3333-4333-8333-333333333333";
const START = 1_800_000_000_000;

afterAll(() => void setSystemTime());

/** One engine replica on this store. `lowFor` gives it a low bitrate for so many seconds. */
function engine(store: ReturnType<typeof memoryStore>, queueFails = 0) {
  const told: string[] = [];
  let fails = queueFails;
  const service = createCameraService(store, {
    triggers: async (_user, type) => (type === "camera.bitrate_low" ? [{ workflow_id: "wf-low", trigger_type: type, config: { kbps: 1500, seconds: 5 }, version: 1 }] : []),
    channelId: async () => "100",
    queue: async (job) => {
      if (fails-- > 0) throw new Error("the queue is away");
      told.push(job.event.type);
    },
    sessionEndedAt: async () => null,
    cameraOfSession: async () => null,
  });
  const sample = { session_id: "44444444-4444-4444-8444-444444444444", node_id: "55555555-5555-4555-8555-555555555555", protocol: "srt", stream_key_id: "cam-1", kbps: 400 };
  const lowFor = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      setSystemTime(new Date(START + i * 1000));
      service.handle({ type: "streamwizard.ingest_stats", userId: USER, payload: sample });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  return { told, lowFor };
}

test("the replica that claimed a moment can tell it again when the queue failed", async () => {
  const { told, lowFor } = engine(memoryStore(), 1);
  await lowFor(12);
  expect(told).toEqual(["camera.bitrate_low"]);
});

test("a moment another replica claimed isn't told again", async () => {
  const store = memoryStore();
  const [a, b] = [engine(store), engine(store)];
  await a.lowFor(12);
  await b.lowFor(12);
  expect([...a.told, ...b.told]).toEqual(["camera.bitrate_low"]);
});
