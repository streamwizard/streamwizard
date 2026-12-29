import { supabase } from "@repo/supabase";
import { createUserStateService } from "@repo/user-state";
import { createViewerStateService } from "@repo/user-state/viewer";
import { overlayWsClient } from "../overlay-ws-client";

/**
 * Saved values, for commands that count or show one.
 *
 * Stream lifecycle (the sys.* keys and the resets) isn't here: only rest-api's
 * webhook hears stream.online and stream.offline, and it owns those.
 *
 * Pushes ride the bot's persistent role=bot socket. Send is fire-and-forget
 * and drops when the socket is down; the DB row is the durable truth and a
 * widget catches up on its next read.
 */
export const userStateService = createUserStateService({
  client: supabase,
  broadcast: (userId, payload) => overlayWsClient.send({ userId, type: "streamwizard.user_state", payload }),
});

export const viewerStateService = createViewerStateService({
  client: supabase,
  broadcast: (userId, payload) => overlayWsClient.send({ userId, type: "streamwizard.viewer_state", payload }),
});
