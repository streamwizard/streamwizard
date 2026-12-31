import { reportError } from "@repo/sentry";
import {
  type APIUser,
  type Client,
  GatewayDispatchEvents,
  type GatewayGuildMemberAddDispatchData,
  type GatewayGuildMemberRemoveDispatchData,
  type GatewayGuildMemberUpdateDispatchData,
  type Guild,
  GuildMember,
  GuildMemberFlags,
  type PartialGuildMember,
  Status,
} from "discord.js";
import { ticketOpenerLeft } from "@/lib/tickets/close/departed";
import { countMember } from "@/modules/analytics/listeners";
import { inviteTracker } from "@/modules/invites/live-tracker";
import * as invites from "@/modules/invites/missed-leaves";
import { forgetLeaver } from "@/modules/privacy/leavers";
import { sayGoodbye } from "@/modules/welcome/departures";
import { welcomeAfterRules, welcomeNewMember } from "@/modules/welcome/new-members";
import * as viewers from "./linked-viewers";

// After a short break in the connection Discord sends what happened in the
// meantime. discord.js takes that in, but tells nobody who joined and who left
// until the connection is whole again. In a streamer's server that is a new
// member without their role, and an invite link with one use too many, which
// the next person would get. So those are told from here.
//
// Our own server never heard of them either, and that stays as it is. Only when
// somebody left, what we counted about them goes there too, and their tickets
// close.

const run = (guild: Guild, ...work: Promise<void>[]): void => {
  for (const one of work) one.catch((error: unknown) => reportError(error, "discord-bot: replayed members", { guildId: guild.id }));
};

/**
 * Who left, as discord.js tells it to its own listeners: without more than
 * their account when the bot didn't know them. Asked before discord.js itself
 * looks at the leave, because then it forgets them.
 */
const whoLeft = (guild: Guild, user: APIUser): GuildMember | PartialGuildMember =>
  guild.members.cache.get(user.id) ?? Reflect.construct(GuildMember, [guild.client, { user }, guild]);

/** Once the bot is connected. */
export function tellReplayedMembers(client: Client<true>): void {
  /** The server, when discord.js keeps this one to itself. */
  const silent = (guildId: string, shardId: number): Guild | undefined =>
    client.ws.shards.get(shardId)?.status === Status.Ready ? undefined : client.guilds.cache.get(guildId);
  // These come just before discord.js itself looks at them, so a member is only up to date a moment later.
  const later = async (guild: Guild, userId: string, work: (member: GuildMember) => Promise<void>) => {
    await Promise.resolve();
    const member = guild.members.cache.get(userId);
    if (member) await work(member);
  };

  client.ws.on(GatewayDispatchEvents.GuildMemberAdd, (data: GatewayGuildMemberAddDispatchData, shardId) => {
    const guild = silent(data.guild_id, shardId);
    if (!guild) return;
    const { id, bot } = data.user;
    run(guild, viewers.memberJoined(guild, id), later(guild, id, welcomeNewMember), later(guild, id, (member) => countMember(member, "joins")));
    if (bot || data.flags & GuildMemberFlags.IsGuest || !data.joined_at) return;
    run(guild, inviteTracker.joined(guild.id, { discordUserId: id, joinedAt: new Date(data.joined_at) }));
  });

  client.ws.on(GatewayDispatchEvents.GuildMemberRemove, (data: GatewayGuildMemberRemoveDispatchData, shardId) => {
    const guild = silent(data.guild_id, shardId);
    if (!guild) return;
    const { id } = data.user;
    const member = whoLeft(guild, data.user);
    run(guild, invites.memberLeft(guild, id), viewers.memberLeft(guild, id), forgetLeaver(guild.id, id), ticketOpenerLeft(guild, id), sayGoodbye(member), countMember(member, "leaves"));
  });

  client.ws.on(GatewayDispatchEvents.GuildMemberUpdate, (data: GatewayGuildMemberUpdateDispatchData, shardId) => {
    const guild = silent(data.guild_id, shardId);
    const pending = guild?.members.cache.get(data.user.id)?.pending ?? null;
    if (guild) run(guild, later(guild, data.user.id, (member) => welcomeAfterRules({ pending }, member)));
  });
}
