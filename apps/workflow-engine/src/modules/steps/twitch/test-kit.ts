import type { TwitchApi } from "@repo/twitch-api";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import type { StepContext, StepServices } from "../types";

/** Shared setup for the Twitch step tests: a context, a raid scope and a fake Twitch client. */

export const BROADCASTER = "12345";

export const ctx: StepContext = {
  userId: "33333333-3333-4333-8333-333333333333",
  broadcasterId: BROADCASTER,
  runId: "11111111-1111-4111-8111-111111111111",
  seq: 2,
  tries: 0,
  idempotencyKey: "x",
  test: false,
  chainDepth: 0,
  chatterId: null,
  starterId: null,
};

/** A raid by user 67890 ("SampleViewer"). */
export const scope = { event: twitchRaid.sample.data, steps: {} };

/** An error shaped like axios's, as Helix failures reach the handlers. */
export function httpError(status: number, { headers = {}, message }: { headers?: Record<string, string>; message?: string } = {}): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status, headers, data: { message } } });
}

/** Services whose Twitch client is `twitch` (only the parts a test touches). */
export function servicesWith(twitch: Record<string, unknown>): StepServices {
  const api = twitch as unknown as TwitchApi;
  return {
    twitch: () => api,
    rememberSentMessage: async () => {},
    discordWebhook: async () => ({ id: "" }),
    overlay: { isPlayer: async () => true, send: async () => "delivered", change: async () => "ok" },
  };
}
