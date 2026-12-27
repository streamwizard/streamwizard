import { channelSettings, createUserStateService } from "@repo/user-state";
import { createViewerStateService } from "@repo/user-state/viewer";
import { pushToUser } from "@repo/ws-client";
import { type StateRefusal, StateRefusedError, type StateServices } from "../steps/types";

/**
 * The state steps' services: channel and viewer values through
 * @repo/user-state, pushed live over ws-server's /internal/broadcast, with the
 * database's refusals turned into StateRefusedError so a step can say why.
 */

/** What the database said no to, from its error code and message; null for anything else (retried). */
export function stateRefusal(error: unknown): StateRefusal | null {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  if (code === "P0002") return "no_definition";
  if (code === "22023") return message?.includes("yes or no") ? "not_yes_no" : "not_a_number";
  if (code === "23514") {
    if (message?.includes("viewer limit")) return "viewer_limit";
    if (message?.includes("limit")) return "key_limit";
    return "too_big";
  }
  return null;
}

async function refused<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    const refusal = stateRefusal(error);
    if (refusal) throw new StateRefusedError(refusal);
    throw error;
  }
}

type Client = Parameters<typeof createUserStateService>[0]["client"];

export function createStateServices(client: Client, wsServerUrl: string | undefined): StateServices {
  const channel = createUserStateService({ client, broadcast: pushToUser("streamwizard.user_state", { wsServerUrl }) });
  const viewer = createViewerStateService({ client, broadcast: pushToUser("streamwizard.viewer_state", { wsServerUrl }) });

  return {
    channel: {
      get: (userId, key) => refused(channel.get(userId, key)),
      set: async (userId, key, value, opId) => (await refused(channel.set(userId, key, value, { opId }))).value,
      increment: async (userId, key, delta, opId) => (await refused(channel.increment(userId, key, delta, { opId }))).value,
      toggle: async (userId, key, opId) => (await refused(channel.toggle(userId, key, { opId }))).value,
      clear: async (userId, key, opId) => void (await refused(channel.delete(userId, key, { opId }))),
      settings: async (userId, key) => {
        const [definitions, current] = await Promise.all([channel.getDefinitions(userId), channel.get(userId, key)]);
        return channelSettings(definitions.find((d) => d.key === key), current);
      },
    },
    viewer: {
      definition: async (userId, key) => {
        const row = await viewer.definition(userId, key);
        return row ? { valueType: row.value_type, defaultValue: row.default_value, allowNegative: row.allow_negative } : null;
      },
      get: (userId, key, viewerId) => refused(viewer.get(userId, key, viewerId)),
      set: (userId, key, who, value, opId) => refused(viewer.set(userId, key, who, value, { opId })),
      increment: (userId, key, who, delta, opId) => refused(viewer.increment(userId, key, who, delta, { opId })),
      toggle: (userId, key, who, opId) => refused(viewer.toggle(userId, key, who, { opId })),
      clear: async (userId, key, viewerId, opId) => void (await refused(viewer.delete(userId, key, viewerId, { opId }))),
      top: async (userId, key, limit) =>
        (await viewer.top(userId, key, limit)).map((row) => ({ viewerId: row.viewer_id, viewerName: row.viewer_name, value: row.value })),
    },
  };
}
