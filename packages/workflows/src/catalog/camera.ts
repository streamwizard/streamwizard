import { z } from "zod";
import { CAMERA_AWAY_MAX_SECONDS } from "../events/types";
import { formatSeconds } from "./flow";
import { defineTrigger, type FieldDef, type OutputDef, type StepDef } from "./types";

/**
 * The connection of a camera that streams through our own ingest server, in
 * any app (StreamWizard Live, IRL Pro, Moblin). The engine watches the live
 * stats and works out these moments itself (modules/camera), so the event's
 * provider is "streamwizard". A camera needs Cloud OBS to connect at all.
 */

const HEAD = {
  provider: "streamwizard" as const,
  id: "sample",
  broadcasterId: "12345",
  occurredAt: "2026-12-22T20:00:00.000Z",
};

const COMMON = { kind: "trigger", provider: "camera", requires: { product: "cloud_obs" } } as const;

const CAMERA: OutputDef = { key: "camera", label: "Camera name", type: "string" };

/** Long enough that a short dip doesn't count, and the same in "lost" and "back" so the two belong together. */
const away = z.number().int().min(5).max(CAMERA_AWAY_MAX_SECONDS).default(10);

const onlyLive = z.boolean().default(true);
const ONLY_LIVE_FIELD: FieldDef = {
  key: "onlyLive",
  label: "Only while I'm live on Twitch",
  input: "boolean",
  help: "Keeps it quiet while you test your camera before a stream.",
};

export const cameraConnected = defineTrigger({
  ...COMMON,
  type: "camera.connected",
  event: "camera.connected",
  label: "Camera connected",
  icon: "video",
  help: "Runs when a camera starts streaming to our server, from any app. A short drop doesn't count as a new start.",
  config: z.object({ onlyLive: z.boolean().default(false) }),
  fields: [{ ...ONLY_LIVE_FIELD, help: "Leave this off if your camera connects before you go live." }],
  outputs: [CAMERA],
  sample: { ...HEAD, type: "camera.connected", data: { camera: "Camera 1" } },
  summary: () => "When my camera connects",
});

export const cameraLost = defineTrigger({
  ...COMMON,
  type: "camera.lost",
  event: "camera.lost",
  label: "Connection lost",
  icon: "video-off",
  help: "Runs when no video comes in from your camera anymore. Also when you stop the camera yourself.",
  config: z.object({ seconds: away, onlyLive }),
  fields: [
    { key: "seconds", label: "Gone for at least", input: "duration_seconds", min: 5, max: CAMERA_AWAY_MAX_SECONDS, help: "A shorter drop doesn't start it." },
    ONLY_LIVE_FIELD,
  ],
  initialConfig: { seconds: 10, onlyLive: true },
  outputs: [CAMERA],
  sample: { ...HEAD, type: "camera.lost", data: { camera: "Camera 1" } },
  summary: (c) => `Camera gone for ${formatSeconds(c.seconds)}`,
});

export const cameraBack = defineTrigger({
  ...COMMON,
  type: "camera.back",
  event: "camera.back",
  label: "Connection back",
  icon: "refresh-cw",
  help: "Runs when video comes in again after your camera was gone.",
  config: z.object({ seconds: away, onlyLive }),
  fields: [
    {
      key: "seconds",
      label: "After it was gone for at least",
      input: "duration_seconds",
      min: 5,
      max: CAMERA_AWAY_MAX_SECONDS,
      help: 'Use the same time as in your "Connection lost" workflow, so one always follows the other.',
    },
    ONLY_LIVE_FIELD,
  ],
  initialConfig: { seconds: 10, onlyLive: true },
  outputs: [CAMERA, { key: "awaySeconds", label: "Seconds it was gone", type: "number" }],
  sample: { ...HEAD, type: "camera.back", data: { camera: "Camera 1", awaySeconds: 42 } },
  summary: (c) => `Camera back after ${formatSeconds(c.seconds)}`,
});

/** Longest time a bitrate has to stay low; the engine keeps this much of it. */
export const LOW_BITRATE_MAX_SECONDS = 120;

export const cameraBitrateLow = defineTrigger({
  ...COMMON,
  type: "camera.bitrate_low",
  event: "camera.bitrate_low",
  label: "Bitrate low",
  icon: "gauge",
  help: "Runs when video still comes in, but too little of it for a good picture. It can run again once the bitrate was good for a while.",
  config: z.object({
    kbps: z.number().int().min(100).max(100_000).default(1500),
    seconds: z.number().int().min(5).max(LOW_BITRATE_MAX_SECONDS).default(10),
    onlyLive,
  }),
  fields: [
    { key: "kbps", label: "Lower than (kbps)", input: "number", min: 100, max: 100_000, help: "Your camera app shows what you normally send." },
    { key: "seconds", label: "For at least", input: "duration_seconds", min: 5, max: LOW_BITRATE_MAX_SECONDS },
    ONLY_LIVE_FIELD,
  ],
  initialConfig: { kbps: 1500, seconds: 10, onlyLive: true },
  outputs: [CAMERA, { key: "kbps", label: "Bitrate (kbps)", type: "number" }],
  sample: { ...HEAD, type: "camera.bitrate_low", data: { camera: "Camera 1", kbps: 850 } },
  summary: (c) => `Bitrate under ${c.kbps} kbps`,
});

export const CAMERA_STEPS: readonly StepDef[] = [cameraConnected, cameraLost, cameraBack, cameraBitrateLow];
