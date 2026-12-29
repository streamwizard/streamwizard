import type { DiscordMember } from "@repo/discord-api";
import { discordLookupMember, discordLookupTwitch } from "@repo/workflows/catalog/discord-members";
import { lookUpViewer } from "../twitch/lookup-viewer";
import { stepPersonId } from "../twitch/text";
import type { StepContext, StepOutputValues, StepResult } from "../types";
import { defineDiscordHandler } from "./failures";
import { memberFacts, memberName, memberOf, NOT_LINKED, stepMemberId } from "./person";
import { ownServers } from "./servers";
import type { DiscordServices } from "./services";

const LOOKUP = { what: "looking them up", needs: "to be in your Discord server" };
const NOBODY: StepResult = { skip: "There was nobody to look up." };

/** Done, not skipped: "Only if" can then ask whether they linked. */
const notLinked = (empty: StepOutputValues): StepResult => ({ ok: true, message: NOT_LINKED, outputs: { linked: false, ...empty } });
/** Empty and not "no": nobody was looked at, so a check on a role is never met. */
const NO_FACTS = { roles: null, daysInServer: null, accountDays: null, isBoosting: null };

async function found(serverId: string, member: DiscordMember) {
  const name = memberName(member);
  return { message: `Found ${name}`, outputs: { name, id: member.user.id, ...(await memberFacts(serverId, member)) } };
}

/** Somebody by their Discord account: in the server where it happened, else in the first of the streamer's own that has them. */
async function lookUpMember(discord: DiscordServices, ctx: StepContext, discordUserId: string): Promise<StepResult> {
  const servers = await ownServers(discord, ctx.userId);
  const here = servers.filter(({ id }) => id === ctx.eventServerId);
  for (const { id } of here.length > 0 ? here : servers) {
    const member = await memberOf(id, discordUserId);
    if (member) return { ok: true, ...(await found(id, member)) };
  }
  return { skip: "They aren't in your Discord server any more, so there was nobody to look up." };
}

export const lookupMemberHandler = defineDiscordHandler(discordLookupMember, LOOKUP, async ({ config, scope, ctx, discord }) => {
  if (config.personFrom === "discord") {
    const discordUserId = stepMemberId(config.memberId, scope);
    return discordUserId ? lookUpMember(discord, ctx, discordUserId) : NOBODY;
  }
  const twitchUserId = stepPersonId(config.userId, scope);
  if (!twitchUserId) return NOBODY;
  const viewer = await discord.linkedViewer(ctx.userId, { twitchUserId });
  // Their name is the one in the server this run is about, when they are in it.
  const serverId = viewer?.guildIds.find((id) => id === ctx.eventServerId) ?? viewer?.guildIds[0];
  const member = viewer && serverId ? await memberOf(serverId, viewer.discord_user_id) : null;
  if (!serverId || !member) return notLinked({ name: "", id: "", ...NO_FACTS });
  const { message, outputs } = await found(serverId, member);
  return { ok: true, message, outputs: { linked: true, ...outputs } };
});

export const lookupTwitchHandler = defineDiscordHandler(discordLookupTwitch, LOOKUP, async ({ config, scope, ctx, services, discord }) => {
  const discordUserId = stepMemberId(config.memberId, scope);
  if (!discordUserId) return NOBODY;
  const viewer = await discord.linkedViewer(ctx.userId, { discordUserId });
  if (!viewer) return notLinked({ id: "", name: "", accountAge: "", accountAgeDays: 0, follows: false, followTime: "", followDays: 0, subTier: "", isSubscriber: false, lastGame: "", channelLink: "" });
  const facts = await lookUpViewer(viewer.twitch_user_id, ctx.broadcasterId, services);
  return "ok" in facts ? { ...facts, outputs: { ...facts.outputs, linked: true } } : facts;
});
