import {
  GatewayDispatchEvents,
  MessageType,
  type Client,
  type GatewayGuildMemberUpdateDispatchData,
  type Guild,
  type GuildMember,
  type Message,
} from "discord.js";
import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import { readServerAccess } from "@/modules/servers/access";
import { postAboutMember } from "./greeting";
import { beforeStop, boostPost, findPostSetup, postInTurn, setPostProblem, type BoostSettings } from "./member-post";

// Somebody boosts a streamer's server. Two things tell: the date of their
// first boost, and the message Discord posts itself for every boost, when the
// server has that on and the bot can read the channel. A second boost of the
// same person is only in that message.

/** A boost from before this isn't news. Discord sends the date with every change to somebody, also when they boost for months. */
const NEW_BOOST_MS = 30 * 60_000;
/** The same when the bot doesn't know what they had before, as after a restart. The copy that ran until then thanked them already. */
const NEW_TO_US_MS = 5 * 60_000;

/** How long the new number of boosts can take to arrive. */
export const countWait = { ms: 2000 };

/** Who was just thanked: the date and Discord's message are about the same boost. */
const thanked = new TtlCache<true>({ ttlMs: 5 * 60_000, maxEntries: 5000 });
/** For tests. */
export const forgetThanked = (): void => thanked.clear();

const DISCORDS_OWN: readonly MessageType[] = [MessageType.GuildBoost, MessageType.GuildBoostTier1, MessageType.GuildBoostTier2, MessageType.GuildBoostTier3];

/** `known`: them from before this change, when discord.js has them. */
export function isNewBoost({ user, premium_since: since }: GatewayGuildMemberUpdateDispatchData, known: Pick<GuildMember, "premiumSinceTimestamp"> | undefined): boolean {
  const at = Date.parse(since ?? "");
  // NaN is not smaller either.
  return !user.bot && Date.now() - at < (known ? NEW_BOOST_MS : NEW_TO_US_MS) && known?.premiumSinceTimestamp !== at;
}

/** Posts the boost message. Never throws. */
export async function thankBooster(member: GuildMember, settings: BoostSettings): Promise<void> {
  const { guild } = member;
  const key = `${guild.id}:${member.id}`;
  if (!settings.boost_enabled || thanked.get(key)) return;
  thanked.set(key, true);
  const countIsNew = Bun.sleep(countWait.ms);
  const post = boostPost(settings);
  await postInTurn(guild.id, post.feature, async () => {
    await countIsNew;
    const setup = await findPostSetup(guild, post);
    if ("problem" in setup) return setPostProblem(guild.id, post.feature, setup.problem, setup.missing);
    await setPostProblem(guild.id, post.feature, await postAboutMember(setup.channel, member, setup.message, post));
  });
}

function boosted(guild: Guild, userId: string): Promise<void> {
  return beforeStop(async () => {
    try {
      const access = await readServerAccess(guild.id);
      if (access?.kind !== "active" || !access.server.settings.boost_enabled) return;
      await thankBooster(await guild.members.fetch(userId), access.server.settings);
    } catch (error) {
      reportError(error, "discord-bot boost: member", { guildId: guild.id });
    }
  });
}

/**
 * Hears every change to a member as Discord sends it: discord.js says nothing
 * when only the date changed. It gets the event after us, so what it knows is
 * from before the change.
 */
export function listenToBoosts(client: Client<true>): void {
  client.ws.on(GatewayDispatchEvents.GuildMemberUpdate, (data: GatewayGuildMemberUpdateDispatchData) => {
    const guild = client.guilds.cache.get(data.guild_id);
    if (guild && isNewBoost(data, guild.members.cache.get(data.user.id))) void boosted(guild, data.user.id);
  });
}

/** For every message: Discord's own about a boost. */
export async function hearBoostMessage(message: Pick<Message, "type" | "guild" | "author">): Promise<void> {
  if (message.guild && DISCORDS_OWN.includes(message.type)) await boosted(message.guild, message.author.id);
}
