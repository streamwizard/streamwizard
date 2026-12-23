import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import type { Database } from "../../types/supabase";
import { getDiscordUserIdForUser } from "../discord/discord";
import { listUserInstanceNodes } from "../obs-nodes/instances";
import { getPlatformEventIdentity, logPlatformEvent, toPlatformEventIdentity } from "../platform/events";
import { deleteTicketAttachments } from "../tickets/tickets";
import { countActiveObsInstances } from "../users/admin-users";
import { getUserIdentity } from "../users/identity";
import { deleteUserData, getTwitchUserIdByUserId } from "../users/user";
import type { AccountDeletionRows } from "./deletion";

/** One more try for the last step, so a hiccup there doesn't mean running the whole deletion again. */
const AUTH_DELETE_ATTEMPTS = 2;

/** The database side of an account deletion. `client` must be a service-role client. */
export function accountDeletionRows(client: SupabaseClient<Database>): AccountDeletionRows {
  /** The admin's name and avatar for the event. A failed lookup leaves them out. */
  async function actorIdentity(actorUserId: string | undefined) {
    if (!actorUserId) return {};
    try {
      const actor = await getPlatformEventIdentity(client, actorUserId);
      return { actor_twitch_username: actor.twitch_username, actor_avatar_url: actor.avatar_url };
    } catch (error) {
      reportError(error, "accounts.delete: actor identity");
      return {};
    }
  }

  return {
    getAuthUser: async (userId) => {
      const { data, error } = await client.auth.admin.getUserById(userId);
      if (error && error.status !== 404) throw error;
      return data?.user ? { createdAt: data.user.created_at } : null;
    },
    countActiveObsInstances: (userId) => countActiveObsInstances(client, userId),
    getTwitchUserId: (userId) => getTwitchUserIdByUserId(client, userId),
    getDiscordUserId: (userId) => getDiscordUserIdForUser(client, userId),
    listObsInstances: (userId) => listUserInstanceNodes(client, userId),
    deleteTicketFiles: (discordUserId, deleteObject) => deleteTicketAttachments(client, discordUserId, deleteObject),
    deleteUserData: async (twitchUserId, reason, actorUserId) => {
      const { error } = await deleteUserData(client, twitchUserId, reason, actorUserId);
      if (error) throw error;
    },
    getIdentity: async (userId) => {
      const identity = await getUserIdentity(client, { userId });
      return identity ? toPlatformEventIdentity(identity) : null;
    },
    logDeleted: async (userId, identity, reason, actorUserId) => {
      await logPlatformEvent(
        client,
        {
          type: "user.deleted",
          subjectUserId: userId,
          actorUserId,
          payload: { ...identity, ...(await actorIdentity(actorUserId)), reason },
        },
        "accounts.delete: platform event",
      );
    },
    deleteAuthUser: async (userId) => {
      let failure: Error | null = null;
      for (let attempt = 0; attempt < AUTH_DELETE_ATTEMPTS; attempt++) {
        const { error } = await client.auth.admin.deleteUser(userId);
        // 404: already gone, which is what this step is after.
        if (!error || error.status === 404) return;
        failure = error;
      }
      throw failure;
    },
  };
}
