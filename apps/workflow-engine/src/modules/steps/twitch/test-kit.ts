import type { TwitchApi } from "@repo/twitch-api";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import type { StepContext, StepServices } from "../types";
import { fakeState } from "../state/fake-state";

/** Shared setup for the Twitch step tests: a context, a raid scope and a fake Twitch client. */

export const BROADCASTER = "12345";

export const ctx: StepContext = {
  userId: "33333333-3333-4333-8333-333333333333",
  broadcasterId: BROADCASTER,
  workflowId: "22222222-2222-4222-8222-222222222222",
  runId: "11111111-1111-4111-8111-111111111111",
  nodeId: "n1",
  seq: 2,
  tries: 0,
  idempotencyKey: "x",
  test: false,
  chainDepth: 0,
  chatterId: null,
  person: null,
  eventServerId: null,
  answerTo: null,
};

/** A raid by user 67890 ("SampleViewer"). */
export const scope = { event: twitchRaid.sample.data, steps: {} };

/** An error shaped like axios's, as Helix failures reach the handlers. */
export function httpError(status: number, { headers = {}, message }: { headers?: Record<string, string>; message?: string } = {}): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status, headers, data: { message } } });
}

/** A call that got no answer: the connection broke (`code`) before Twitch's response came. */
export function noAnswer(code = "ECONNRESET", url = "/helix"): Error {
  return Object.assign(new Error("socket hang up"), { isAxiosError: true, code, config: { url } });
}

/** `schedule.findSegment` for a schedule with these streams. */
export function findIn<T>(segments: T[]) {
  return async (matches: (segment: T) => boolean): Promise<T | null> => segments.find(matches) ?? null;
}

/** Services whose Twitch client is `twitch` (only the parts a test touches). */
export function servicesWith(twitch: Record<string, unknown>): StepServices {
  const api = twitch as unknown as TwitchApi;
  return {
    twitch: () => api,
    rememberSentMessage: async () => {},
    findSentChat: async () => null,
    lostAnswers: { get: async () => null, save: async () => {}, forget: async () => {} },
    discordWebhook: async () => ({ id: "" }),
    discordAnswer: { find: async () => null, isFirst: async () => true, send: async () => {} },
    discord: null,
    obs: async () => [],
    overlay: { playerScene: async () => "scene", send: async () => "delivered", change: async () => "ok" },
    phone: async () => "delivered",
    state: fakeState().state,
    queue: { setOpen: async () => true, next: async () => [], empty: async () => 0, waiting: async () => 0 },
    editCommands: {
      add: async (_user, name) => ({ outcome: "done", name, message: "" }),
      edit: async (_user, name) => ({ outcome: "done", name, message: "" }),
      remove: async (_user, name) => ({ outcome: "done", name, message: "" }),
    },
    quotes: { get: async () => null, random: async () => null, add: async () => "full", remove: async () => false },
    switchTimer: async () => null,
  };
}
