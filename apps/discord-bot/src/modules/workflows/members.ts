import {
  GatewayDispatchEvents,
  GuildMemberFlags,
  Status,
  type Client,
  type GatewayGuildMemberAddDispatchData,
  type GatewayGuildMemberRemoveDispatchData,
  type GatewayGuildMemberUpdateDispatchData,
  type Guild,
  type GuildMember,
} from "discord.js";
import { supabase } from "@repo/supabase";
import { getInviteLink } from "@repo/supabase/queries/discord/servers/invites";
import { getViewerLink } from "@repo/supabase/queries/discord/servers/viewers";
import { accountLinked, memberJoined, memberLeft, rulesAgreed, serverBoosted } from "@repo/workflows/events/discord";
import type { DiscordInvite } from "@repo/workflows/events/discord-types";
import { type Arrival, inviteCodeOf } from "@/modules/invites/member-link";
import { getServerAccess, mayStart, readServerAccess } from "@/modules/servers/access";
import { handIn, inBackground, reportWorkflowError } from "./hand-in";
import { serverMay } from "./limits";
import { anyUses, knownTriggers, type LiveTrigger, triggersIn } from "./live-triggers";
import { goneMember, knownMember, sentMember } from "./member-facts";
import { memberChanged, rolesNow } from "./role-watch";
import { workflowServer } from "./server";

const JOINED = "discord.member_joined";
const LEFT = "discord.member_left";
const AGREED = "discord.rules_agreed";
const BOOSTED = "discord.server_boosted";
const LINKED = "discord.account_linked";
/** A boost from before this isn't news: Discord sends somebody who boosts for months with every change to them. Room for a break in the connection. */
const NEW_BOOST_MS = 30 * 60_000;

/** A workflow that asks which link it was starts this much later at most. */
const INVITE_WAIT_MS = 10_000;

/** The link somebody came in with, when a workflow asks for it. Null when nobody knows. */
async function inviteFor(triggers: readonly LiveTrigger[], arrival: Arrival): Promise<DiscordInvite | null> {
  try {
    if (!mayStart(await getServerAccess(arrival.guildId), "invites") || !(await anyUses(triggers, "event.invite"))) return null;
    const code = await inviteCodeOf(arrival, INVITE_WAIT_MS);
    return code === null ? null : { code, name: (await getInviteLink(supabase, arrival.guildId, code))?.name ?? code };
  } catch (error) {
    // The workflow still starts, as with a link nobody knows.
    reportWorkflowError(error, "invite link", arrival.guildId);
    return null;
  }
}

function somebodyJoined(data: GatewayGuildMemberAddDispatchData): void {
  const { guild_id: guildId, user, joined_at: joinedAt } = data;
  rolesNow(guildId, user.id, data.roles);
  // A guest is only there for one voice call.
  if (user.bot || data.flags & GuildMemberFlags.IsGuest || !joinedAt) return;
  inBackground("join", guildId, async () => {
    const server = workflowServer(guildId, await readServerAccess(guildId));
    if (!server) return;
    const triggers = triggersIn(server, await knownTriggers(), JOINED);
    if (triggers.length === 0 || !serverMay(guildId, JOINED)) return;
    const { guild, broadcasterId } = server;
    const member = sentMember(guild, data);
    const at = new Date(joinedAt);
    const invite = await inviteFor(triggers, { guildId, discordUserId: user.id, joinedAt: at });
    await handIn(server, memberJoined({ broadcasterId, server: { id: guildId, name: guild.name }, member, at, invite }));
  });
}

/** `known`: what discord.js still had of them. Discord itself only sends who it was. */
function somebodyLeft({ guild_id: guildId, user }: GatewayGuildMemberRemoveDispatchData, known: GuildMember | undefined): void {
  rolesNow(guildId, user.id, []);
  if (user.bot || known?.flags.has(GuildMemberFlags.IsGuest)) return;
  const at = new Date();
  inBackground("leave", guildId, async () => {
    const server = workflowServer(guildId, await readServerAccess(guildId));
    if (!server || triggersIn(server, await knownTriggers(), LEFT).length === 0 || !serverMay(guildId, LEFT)) return;
    const { guild, broadcasterId } = server;
    await handIn(server, memberLeft({ broadcasterId, server: { id: guildId, name: guild.name }, member: known ? knownMember(known) : goneMember(user), at }));
  });
}

/** `known`: them from before this change, when discord.js has them. After a restart only the date tells whether a boost is new. */
function maybeBoosted(data: GatewayGuildMemberUpdateDispatchData, known: GuildMember | undefined): void {
  const { guild_id: guildId, user, premium_since: since } = data;
  const at = new Date(since ?? Number.NaN);
  if (user.bot || !(Date.now() - at.getTime() < NEW_BOOST_MS) || known?.premiumSinceTimestamp === at.getTime()) return;
  inBackground("boost", guildId, async () => {
    const server = workflowServer(guildId, await readServerAccess(guildId));
    if (!server || triggersIn(server, await knownTriggers(), BOOSTED).length === 0 || !serverMay(guildId, BOOSTED)) return;
    const { guild, broadcasterId } = server;
    await handIn(server, serverBoosted({ broadcasterId, server: { id: guildId, name: guild.name }, member: sentMember(guild, data), at }));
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

  // discord.js gets the event after us, so this is from before it.
  const known = (data: GatewayGuildMemberRemoveDispatchData) => client.guilds.cache.get(data.guild_id)?.members.cache.get(data.user.id);

  on(GatewayDispatchEvents.GuildMemberAdd, somebodyJoined);
  on(GatewayDispatchEvents.GuildMemberRemove, (data: GatewayGuildMemberRemoveDispatchData) => somebodyLeft(data, known(data)));
  on(GatewayDispatchEvents.GuildMemberUpdate, (data: GatewayGuildMemberUpdateDispatchData, shardId) => {
    maybeBoosted(data, known(data));
    memberChanged(data.guild_id, data, client.ws.shards.get(shardId)?.status !== Status.Ready);
  });
}

/** Somebody agreed to the rules of a streamer's server, with our button or on Discord's own screen. Who does both, or soon presses again, is one event (see `rulesAgreed`). */
export function agreedToRules(member: GuildMember): void {
  const { guild } = member;
  inBackground("rules", guild.id, async () => {
    const server = workflowServer(guild.id, await readServerAccess(guild.id));
    if (!server || triggersIn(server, await knownTriggers(), AGREED).length === 0 || !serverMay(guild.id, AGREED)) return;
    await handIn(
      server,
      rulesAgreed({
        broadcasterId: server.broadcasterId,
        server: { id: guild.id, name: guild.name },
        member: knownMember(member),
        joinedAt: member.joinedAt,
        at: new Date(),
      }),
    );
  });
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
      member: knownMember(member),
      user: { id: link.twitch_user_id, login: link.twitch_login, name: link.twitch_display_name },
      at: new Date(link.linked_at),
    }),
  );
}
