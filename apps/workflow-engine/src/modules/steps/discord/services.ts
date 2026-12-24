import { listReservedRoleIds } from "@repo/supabase/queries/discord/servers/reserved-roles";
import { endRoleGrants, requestWorkflowRole } from "@repo/supabase/queries/discord/servers/role-grants";
import { markRoleChanges } from "@repo/supabase/queries/discord/servers/role-marks";
import { listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { findLinkedViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { deleteWorkflowMessage, findWorkflowMessage, recordWorkflowMessage } from "@repo/supabase/queries/discord/servers/workflow-messages";
import { isSnowflake } from "@repo/schemas/ids";
import type { DBClient } from "@/types/db";

/** Every argument of a query but the client. */
type Asked<Query> = Query extends (client: DBClient, ...args: infer Args) => infer Answer ? (...args: Args) => Answer : never;

/** Next to every change in the audit log of the streamer's server. */
export const AUDIT_LOG_REASON = "A StreamWizard workflow";

/** A server of the streamer in which their workflows may do things right now. */
export type StreamerServer = {
  id: string;
  name: string;
  /** The Discord account that added the bot. A workflow does nothing there that this person couldn't do. */
  addedBy: string | null;
};

/**
 * What the Discord steps read and save. None of these check whose server an
 * id is from: servers.ts does that, and a step asks it before it does
 * anything with a channel, a role or a server.
 */
export type DiscordServices = {
  /** Our bot's own user id, or null when its token doesn't tell. */
  botId: string | null;
  servers(userId: string): Promise<StreamerServer[]>;
  /** Who somebody is on the other platform, as far as this streamer may know: people in their servers who linked. */
  linkedViewer: Asked<typeof findLinkedViewer>;
  reservedRoleIds: Asked<typeof listReservedRoleIds>;
  requestRole: Asked<typeof requestWorkflowRole>;
  endRoleGrants: Asked<typeof endRoleGrants>;
  markRoleChanges: Asked<typeof markRoleChanges>;
  recordMessage: Asked<typeof recordWorkflowMessage>;
  findMessage: Asked<typeof findWorkflowMessage>;
  forgetMessage: Asked<typeof deleteWorkflowMessage>;
};

/** A bot's token starts with its user id, in base64. */
function idInToken(token: string): string | null {
  const id = Buffer.from(token.split(".")[0] ?? "", "base64").toString("latin1");
  return isSnowflake(id) ? id : null;
}

export function createDiscordServices(client: DBClient, botToken: string): DiscordServices {
  return {
    botId: idInToken(botToken),
    servers: async (userId) =>
      (await listActiveServers(client, { userId })).map(({ server }) => ({
        id: server.guild_id,
        name: server.name,
        addedBy: server.added_by_discord_user_id,
      })),
    linkedViewer: (...args) => findLinkedViewer(client, ...args),
    reservedRoleIds: (...args) => listReservedRoleIds(client, ...args),
    requestRole: (...args) => requestWorkflowRole(client, ...args),
    endRoleGrants: (...args) => endRoleGrants(client, ...args),
    markRoleChanges: (...args) => markRoleChanges(client, ...args),
    recordMessage: (...args) => recordWorkflowMessage(client, ...args),
    findMessage: (...args) => findWorkflowMessage(client, ...args),
    forgetMessage: (...args) => deleteWorkflowMessage(client, ...args),
  };
}
