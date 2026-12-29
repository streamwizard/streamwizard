"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import {
  createRoleRule,
  deleteRoleRule,
  type DiscordRoleRule,
  getRoleRule,
  listRoleRules,
  type RoleRulePatch,
  updateRoleRule,
} from "@repo/supabase/queries/discord/servers/role-rules";
import { rescheduleViewerChecks } from "@repo/supabase/queries/discord/servers/viewers";
import { getTwitchLinkByUserId } from "@repo/supabase/queries/users/user";
import { ActionError } from "@/lib/action-error";
import type { AuthContext } from "@/lib/auth";
import { POST_CHANNELS } from "@/lib/discord/picker-options";
import { type ChannelReward, loadChannelRewards, REWARDS_UNREAD } from "@/lib/discord/roles/rewards";
import { ruleOfSlot, TWITCH_ROLE_SLOTS, TWITCH_ROLES, type TwitchRoleSlot } from "@/lib/discord/roles/twitch-roles";
import { discordServerPath } from "@/lib/discord/pages";
import {
  changeRewardRoleSchema,
  linkMessageSchema,
  liveRoleSchema,
  newRewardRoleSchema,
  rewardRoleIdSchema,
  twitchRolesSchema,
} from "@/schemas/discord/roles";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import { checkChannel, checkRoleToGive } from "@/server/discord/servers/checked-ids";
import type { ActiveServer } from "@/server/discord/servers/page";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";
import { countSend } from "@/server/discord/servers/send-limit";

const CHANGED_ELSEWHERE = "These roles were changed somewhere else in the meantime. Reload the page to see them, then try again.";

/** The overview shows these roles too. */
const refreshPages = (guildId: string) => revalidatePath(discordServerPath(guildId), "layout");

interface RoleChange {
  slot: TwitchRoleSlot;
  rule: DiscordRoleRule | undefined;
  roleId: string | null;
}

/** Another role for a rule. What was wrong with the old one is over; the next check says what is wrong with the new one. */
async function changeRule(guildId: string, ruleId: string, patch: RoleRulePatch): Promise<void> {
  if (!(await updateRoleRule(supabaseAdmin, guildId, ruleId, patch))) throw new ActionError(CHANGED_ELSEWHERE);
  await clearProblems(supabaseAdmin, { guildId, feature: "twitch_roles", subjectId: ruleId });
}

/** Says which of the rows a refusal is about. */
async function checkTwitchRole(server: ActiveServer["server"], slot: TwitchRoleSlot, roleId: string): Promise<void> {
  const { label, reason } = TWITCH_ROLES[slot];
  try {
    await checkRoleToGive(server, roleId, { forModerators: reason.kind === "moderator" });
  } catch (error) {
    throw error instanceof ActionError ? new ActionError(`${label}: ${error.message}`) : error;
  }
}

async function saveTwitchRole(guildId: string, { slot, rule, roleId }: RoleChange): Promise<void> {
  if (!roleId) {
    if (rule) await deleteRoleRule(supabaseAdmin, guildId, rule.id);
  } else if (rule) {
    await changeRule(guildId, rule.id, { role_id: roleId });
  } else if (!(await createRoleRule(supabaseAdmin, guildId, { ...TWITCH_ROLES[slot].reason, role_id: roleId }))) {
    throw new ActionError(CHANGED_ELSEWHERE);
  }
}

/** Which role followers, subs, VIPs and mods get. Only the rows that are sent change. */
export async function saveDiscordTwitchRoles(input: z.input<typeof twitchRolesSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    {
      schema: twitchRolesSchema,
      tag: "discord.twitch-roles",
      failed: "Couldn't save all of it. Reload the page to see which roles are saved, and pick the others again.",
    },
    async ({ server }, { guildId, roles }) => {
      const rules = await listRoleRules(supabaseAdmin, guildId);
      const changes = TWITCH_ROLE_SLOTS.flatMap((slot): RoleChange[] => {
        const roleId = roles[slot];
        const rule = ruleOfSlot(rules, slot);
        return roleId === undefined || roleId === (rule?.role_id ?? null) ? [] : [{ slot, rule, roleId }];
      });
      // All of them before the first is saved, so a refusal leaves everything as it was.
      for (const { slot, roleId } of changes) if (roleId) await checkTwitchRole(server, slot, roleId);
      try {
        for (const change of changes) await saveTwitchRole(guildId, change);
        // Also when nothing changed: an earlier save may have stopped before this.
        await rescheduleViewerChecks(supabaseAdmin, guildId, new Date());
      } finally {
        refreshPages(guildId);
      }
      return {};
    },
  );
}

/** The reward as Twitch has it now, on the channel of this account. */
async function findReward({ supabase, user, broadcasterId }: AuthContext, rewardId: string): Promise<ChannelReward> {
  const link = await getTwitchLinkByUserId(supabase, user.id);
  const found = await loadChannelRewards(broadcasterId, link?.twitch_scopes ?? null);
  if (found.status !== "ready") throw new ActionError(REWARDS_UNREAD[found.status]);
  const reward = found.rewards.find(({ id }) => id === rewardId);
  if (!reward) throw new ActionError("That reward isn't on your channel any more. Pick another one.");
  return reward;
}

/** From now on, whoever redeems this reward gets the role. */
export async function addDiscordRewardRole(input: z.input<typeof newRewardRoleSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: newRewardRoleSchema, tag: "discord.reward-role.add", failed: "Couldn't save that role. Try again in a minute." },
    async ({ server }, { guildId, rewardId, roleId, days }, auth) => {
      await checkRoleToGive(server, roleId);
      const reward = await findReward(auth, rewardId);
      const rule = await createRoleRule(supabaseAdmin, guildId, {
        kind: "reward",
        reward_id: reward.id,
        reward_title: reward.title,
        role_id: roleId,
        grant_days: days,
      });
      if (!rule) throw new ActionError(`"${reward.title}" gives a role in this server already. Change that one instead.`);
      refreshPages(guildId);
      return {};
    },
  );
}

/** Another role takes the old one back; other days count from the next redemption. */
export async function changeDiscordRewardRole(input: z.input<typeof changeRewardRoleSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: changeRewardRoleSchema, tag: "discord.reward-role.change", failed: "Couldn't save that role. Try again in a minute." },
    async ({ server }, { guildId, ruleId, roleId, days }) => {
      const rule = await getRoleRule(supabaseAdmin, guildId, ruleId);
      if (rule?.kind !== "reward") throw new ActionError(CHANGED_ELSEWHERE);
      if (rule.role_id !== roleId) await checkRoleToGive(server, roleId);
      await changeRule(guildId, ruleId, { role_id: roleId, grant_days: days });
      refreshPages(guildId);
      return {};
    },
  );
}

/** The reward gives no role any more, and the role comes off for everybody who got it that way. */
export async function removeDiscordRewardRole(input: z.input<typeof rewardRoleIdSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: rewardRoleIdSchema, tag: "discord.reward-role.remove", failed: "Couldn't remove that role. Try again in a minute." },
    async (_, { guildId, ruleId }) => {
      const rule = await getRoleRule(supabaseAdmin, guildId, ruleId);
      if (rule && rule.kind !== "reward") throw new ActionError(CHANGED_ELSEWHERE);
      await deleteRoleRule(supabaseAdmin, guildId, ruleId);
      refreshPages(guildId);
      return {};
    },
  );
}

/** The role the streamer has while they're live. Without one there is nothing to give, so the switch goes off with it. */
export async function saveDiscordLiveRole(input: z.input<typeof liveRoleSchema>): Promise<DiscordActionResult<{ botKnows: boolean }>> {
  return discordServerAction(
    input,
    { schema: liveRoleSchema, tag: "discord.live-role", failed: "Couldn't save the live role. Try again in a minute." },
    async ({ server, settings }, { guildId, roleId }) => {
      if (roleId) await checkRoleToGive(server, roleId);
      const { botKnows } = await saveDiscordSettings(
        settings,
        // The first role also switches it on: there is nothing else to set.
        roleId ? { live_role_id: roleId, ...(settings.live_role_id === null && { live_role_enabled: true }) } : { live_role_id: null, live_role_enabled: false },
      );
      // They were about the old role. Without a role the switch is off, and that clears them.
      if (roleId) await clearProblems(supabaseAdmin, { guildId, feature: "live_role" });
      refreshPages(guildId);
      return { botKnows };
    },
  );
}

/** Posts the message with the "Connect Twitch" button in a channel, moves it there, or takes it away. */
export async function placeDiscordLinkMessage(
  input: z.input<typeof linkMessageSchema>,
): Promise<DiscordActionResult<{ channelId: string | null }>> {
  return discordServerAction(
    input,
    { schema: linkMessageSchema, tag: "discord.link-message", failed: "Couldn't change the message. Look in Discord before you try again." },
    async ({ server }, { guildId, channelId }) => {
      if (channelId) {
        await checkChannel(server, channelId, POST_CHANNELS);
        countSend(guildId);
      }
      const answer = await discordBot.placeLinkPanel(guildId, { channelId });
      // Also after a no: the new message can be there while the old one couldn't be deleted.
      refreshPages(guildId);
      if (!answer.ok) throw new ActionError(answer.error);
      return { channelId: answer.data.channelId };
    },
  );
}
