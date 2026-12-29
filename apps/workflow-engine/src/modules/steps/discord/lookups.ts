import { discordLookupMember, discordLookupTwitch } from "@repo/workflows/catalog/discord-members";
import { lookUpViewer } from "../twitch/lookup-viewer";
import { stepPersonId } from "../twitch/text";
import type { StepResult } from "../types";
import { defineDiscordHandler } from "./failures";
import { memberName, memberOf, NOT_LINKED, stepMemberId } from "./person";

const LOOKUP = { what: "looking them up", needs: "to be in your Discord server" };
const NOBODY: StepResult = { skip: "There was nobody to look up." };

/** Done, not skipped: "Only if" can then ask whether they linked. */
const notLinked = (empty: Record<string, string | number | boolean>): StepResult => ({ ok: true, message: NOT_LINKED, outputs: { linked: false, ...empty } });

export const lookupMemberHandler = defineDiscordHandler(discordLookupMember, LOOKUP, async ({ config, scope, ctx, discord }) => {
  const twitchUserId = stepPersonId(config.userId, scope);
  if (!twitchUserId) return NOBODY;
  const viewer = await discord.linkedViewer(ctx.userId, { twitchUserId });
  // Their name is the one in the server this run is about, when they are in it.
  const serverId = viewer?.guildIds.find((id) => id === ctx.eventServerId) ?? viewer?.guildIds[0];
  const member = viewer && serverId ? await memberOf(serverId, viewer.discord_user_id) : null;
  if (!member) return notLinked({ name: "", id: "" });
  const name = memberName(member);
  return { ok: true, message: `Found ${name}`, outputs: { linked: true, name, id: member.user.id } };
});

export const lookupTwitchHandler = defineDiscordHandler(discordLookupTwitch, LOOKUP, async ({ config, scope, ctx, services, discord }) => {
  const discordUserId = stepMemberId(config.memberId, scope);
  if (!discordUserId) return NOBODY;
  const viewer = await discord.linkedViewer(ctx.userId, { discordUserId });
  if (!viewer) return notLinked({ id: "", name: "", accountAge: "", accountAgeDays: 0, follows: false, followTime: "", followDays: 0, subTier: "", isSubscriber: false });
  const facts = await lookUpViewer(viewer.twitch_user_id, ctx.broadcasterId, services);
  return "ok" in facts ? { ...facts, outputs: { ...facts.outputs, linked: true } } : facts;
});
