import {
  GatewayDispatchEvents,
  GuildMemberFlags,
  Status,
  type Client,
  type GatewayGuildMemberAddDispatchData,
  type GatewayGuildMemberRemoveDispatchData,
  type GatewayGuildMemberUpdateDispatchData,
  type Guild,
} from "discord.js";
import { supabase } from "@repo/supabase";
import { getViewerLink } from "@repo/supabase/queries/discord/servers/viewers";
import { accountLinked, memberJoined } from "@repo/workflows/events/discord";
import { getServerAccess, readServerAccess } from "@/modules/servers/access";
import { handIn, inBackground, reportWorkflowError } from "./hand-in";
import { serverMay } from "./limits";
import { knownTriggers, triggersIn } from "./live-triggers";
import { nameOf } from "./names";
import { memberChanged, rolesNow } from "./role-watch";
import { workflowServer } from "./server";

const JOINED = "discord.member_joined";
const LINKED = "discord.account_linked";

function somebodyJoined(data: GatewayGuildMemberAddDispatchData): void {
  const { guild_id: guildId, user, joined_at: joinedAt } = data;
  rolesNow(guildId, user.id, data.roles);
  // A guest is only there for one voice call.
  if (user.bot || data.flags & GuildMemberFlags.IsGuest || !joinedAt) return;
  inBackground("join", guildId, async () => {
    const server = workflowServer(guildId, await readServerAccess(guildId));
    if (!server || triggersIn(server, await knownTriggers(), JOINED).length === 0 || !serverMay(guildId, JOINED)) return;
    const { guild, broadcasterId } = server;
    await handIn(server, memberJoined({ broadcasterId, server: { id: guildId, name: guild.name }, member: { id: user.id, name: nameOf(data) }, at: new Date(joinedAt) }));
  });
}

/**
 * Hears who comes, goes and changes, as Discord sends it. Not from discord.js's
 * own events: those leave out a change to somebody the bot didn't come across
 * since it started, and everything that happened during a short break in the
 * connection.
 */
export function listenToMembers(client: Client<true>): void {
  const on = <T extends { guild_id: string }>(type: GatewayDispatchEvents, hear: (data: T, shardId: number) => void) =>
    client.ws.on(type, (data: T, shardId: number) => {
      try {
        hear(data, shardId);
      } catch (error) {
        // discord.js still has to get this one.
        reportWorkflowError(error, "members", data.guild_id);
      }
    });

  on(GatewayDispatchEvents.GuildMemberAdd, somebodyJoined);
  on(GatewayDispatchEvents.GuildMemberRemove, (data: GatewayGuildMemberRemoveDispatchData) => rolesNow(data.guild_id, data.user.id, []));
  on(GatewayDispatchEvents.GuildMemberUpdate, (data: GatewayGuildMemberUpdateDispatchData, shardId) =>
    memberChanged(data.guild_id, data, client.ws.shards.get(shardId)?.status !== Status.Ready),
  );
}

/** Somebody in this server just linked their Twitch account. */
export async function somebodyLinked(guild: Guild, discordUserId: string): Promise<void> {
  const server = workflowServer(guild.id, await getServerAccess(guild.id));
  if (!server || triggersIn(server, await knownTriggers(), LINKED).length === 0 || !serverMay(guild.id, LINKED)) return;
  const link = await getViewerLink(supabase, { discordUserId });
  // Unlinked again already.
  if (!link) return;
  const member = await guild.members.fetch(discordUserId);
  await handIn(
    server,
    accountLinked({
      broadcasterId: server.broadcasterId,
      server: { id: guild.id, name: guild.name },
      member: { id: member.id, name: member.displayName },
      user: { id: link.twitch_user_id, login: link.twitch_login, name: link.twitch_display_name },
      at: new Date(link.linked_at),
    }),
  );
}
