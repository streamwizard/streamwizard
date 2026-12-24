import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type OBSWebSocket from "obs-websocket-js";

const BASE = await mkdtemp(join(tmpdir(), "plan-video-"));
process.env.OBS_CONFIG_BASE = BASE;
afterAll(() => rm(BASE, { recursive: true, force: true }));

const { checkPlanVideo, isRaised, rememberPlanVideo } = await import("./plan-video");

const PLAN = { baseWidth: 1920, baseHeight: 1080, outputWidth: 1280, outputHeight: 720, fpsNumerator: 30, fpsDenominator: 1 };
let video: typeof PLAN;
let live: boolean;
let sent: string[];

const obs = {
  call: async (request: string, data?: typeof PLAN) => {
    sent.push(request);
    if (request === "GetVideoSettings") return video;
    if (request === "GetStreamStatus") return { outputActive: live };
    if (request === "SetVideoSettings") return void (video = data!);
    throw new Error(`unexpected request ${request}`);
  },
} as unknown as OBSWebSocket;

beforeEach(async () => {
  await rm(join(BASE, "i"), { recursive: true, force: true });
  await mkdir(join(BASE, "i"));
  video = PLAN;
  live = false;
  sent = [];
});

test("settings raised after the start are put back", async () => {
  await rememberPlanVideo(obs, "i");
  video = { ...PLAN, outputWidth: 1920, outputHeight: 1080, fpsNumerator: 60 };
  expect(await checkPlanVideo(obs, "i")).toBe("put back");
  expect(video).toEqual(PLAN);
  expect(await checkPlanVideo(obs, "i")).toBe("within plan");
});

test("nothing is changed during a stream, and it is put back after it", async () => {
  await rememberPlanVideo(obs, "i");
  video = { ...PLAN, fpsNumerator: 60 };
  live = true;
  expect(await checkPlanVideo(obs, "i")).toBe("raised while live");
  expect(sent).not.toContain("SetVideoSettings");
  live = false;
  expect(await checkPlanVideo(obs, "i")).toBe("put back");
});

test("a second start event in the same run keeps the plan's settings", async () => {
  await rememberPlanVideo(obs, "i");
  video = { ...PLAN, fpsNumerator: 60 };
  await rememberPlanVideo(obs, "i");
  expect(await checkPlanVideo(obs, "i")).toBe("put back");
});

test("an instance that was already running when the manager started is left alone", async () => {
  video = { ...PLAN, fpsNumerator: 240 };
  expect(await checkPlanVideo(obs, "i")).toBe("within plan");
  expect(sent).toEqual([]);
});

test("isRaised looks at pixels and frame rate, up only", () => {
  expect(isRaised(PLAN, PLAN)).toBe(false);
  expect(isRaised({ ...PLAN, baseWidth: 1080, baseHeight: 1920 }, PLAN)).toBe(false); // vertical
  expect(isRaised({ ...PLAN, baseWidth: 1280, baseHeight: 720, fpsNumerator: 24 }, PLAN)).toBe(false);
  expect(isRaised({ ...PLAN, fpsNumerator: 30000, fpsDenominator: 1001 }, PLAN)).toBe(false);
  expect(isRaised({ ...PLAN, fpsNumerator: 60000, fpsDenominator: 1001 }, PLAN)).toBe(true);
  expect(isRaised({ ...PLAN, baseWidth: 3840, baseHeight: 2160 }, PLAN)).toBe(true);
  expect(isRaised({ ...PLAN, outputWidth: 1920, outputHeight: 1080 }, PLAN)).toBe(true);
});
