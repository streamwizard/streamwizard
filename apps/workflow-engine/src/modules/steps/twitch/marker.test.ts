import { describe, expect, test } from "bun:test";
import type { TwitchApi } from "@repo/twitch-api";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import type { StepContext, StepServices } from "../types";
import { markerHandler } from "./marker";

const ctx: StepContext = {
  userId: "33333333-3333-4333-8333-333333333333",
  broadcasterId: "12345",
  runId: "11111111-1111-4111-8111-111111111111",
  seq: 2,
  idempotencyKey: "x",
  test: false,
  chainDepth: 0,
};
const scope = { event: twitchRaid.sample.data, steps: {} };

function httpError(status: number): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status } });
}

function services(createMarker: () => Promise<unknown>): StepServices {
  const twitch = { markers: { createMarker } } as unknown as TwitchApi;
  return { twitch: () => twitch, rememberSentMessage: async () => {}, overlay: { isPlayer: async () => true, send: async () => "delivered" } };
}

describe("marker step", () => {
  test("offline (Helix 404) is a skip that says why, not a failure", async () => {
    const result = await markerHandler.run({ config: { description: "" }, scope, ctx, services: services(async () => Promise.reject(httpError(404))) });
    expect(result).toEqual({ skip: "Markers only work while you're live (with VODs on, after the first few seconds of a stream)." });
  });

  test("live adds the marker", async () => {
    const result = await markerHandler.run({ config: { description: "" }, scope, ctx, services: services(async () => ({ id: "m1" })) });
    expect(result).toEqual({ ok: true, message: "Added a stream marker" });
  });
});
