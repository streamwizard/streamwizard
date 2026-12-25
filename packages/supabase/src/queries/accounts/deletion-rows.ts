import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { getDiscordUserIdForUser, listDiscordAccountsOfUser } from "../discord/discord";
import { deleteLiveDiagnosticsFilesOfUser } from "../live/diagnostics-files";
import { listUserInstanceNodes } from "../obs-nodes/instances";
import { deleteTicketAttachments } from "../tickets/tickets";
import { countActiveObsInstances } from "../users/admin-users";
import { deleteUserData, getTwitchUserIdByUserId } from "../users/user";
import type { AccountDeletionRows } from "./deletion";
import { dropServerRow, listOwnedDiscordServers } from "./discord-servers";

/** One more try for the last step, so a hiccup there doesn't mean running the whole deletion again. */
const AUTH_DELETE_ATTEMPTS = 2;

/** The database side of an account deletion. `client` must be a service-role client. */
export function accountDeletionRows(client: SupabaseClient<Database>): AccountDeletionRows {
  return {
    getAuthUser: async (userId) => {
      const { data, error } = await client.auth.admin.getUserById(userId);
      if (error && error.status !== 404) throw error;
      return data?.user ? { createdAt: data.user.created_at } : null;
    },
    countActiveObsInstances: (userId) => countActiveObsInstances(client, userId),
    getTwitchUserId: (userId) => getTwitchUserIdByUserId(client, userId),
    getDiscordUserId: (userId) => getDiscordUserIdForUser(client, userId),
    listDiscordServers: (userId) => listOwnedDiscordServers(client, userId),
    dropOwnServerRow: (userId, ownGuildId) => dropServerRow(client, userId, ownGuildId),
    listObsInstances: (userId) => listUserInstanceNodes(client, userId),
    deleteDiagnosticsFiles: (userId) => deleteLiveDiagnosticsFilesOfUser(client, userId),
    deleteTicketFiles: async (userId, deleteObject) =>
      deleteTicketAttachments(client, await listDiscordAccountsOfUser(client, userId), deleteObject),
    deleteUserData: async (userId, reason, actorUserId) => {
      const { error } = await deleteUserData(client, userId, reason, actorUserId);
      if (error) throw error;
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
