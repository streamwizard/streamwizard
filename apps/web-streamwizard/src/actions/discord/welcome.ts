"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { createBuiltMessage, saveBuiltMessageDraft } from "@repo/supabase/queries/discord/built-messages";
import { listMessageSchedules } from "@repo/supabase/queries/discord/servers/message-schedules";
import { listRoleRules } from "@repo/supabase/queries/discord/servers/role-rules";
import { ActionError } from "@/lib/action-error";
import { messageStatus } from "@/lib/discord/messages/design";
import type { Refusal } from "@/lib/discord/messages/refusal";
import { discordServerPath } from "@/lib/discord/pages";
import { ROLE_FROM_TWITCH, waitsForRules } from "@/lib/discord/welcome/join-role";
import { discordServerSchema } from "@/schemas/discord";
import { discordBoostSchema, discordJoinRoleSchema, discordLeaveSchema, discordWelcomeSchema, pickRulesSchema, startRulesSchema } from "@/schemas/discord/welcome";
import { refuseChannel, refuseDraft } from "@/server/discord/messages/checks";
import { getMessage, revalidateMessages, tellAboutRoles } from "@/server/discord/messages/rows";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import { checkRoleToGive } from "@/server/discord/servers/checked-ids";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";
import { countSend } from "@/server/discord/servers/send-limit";
import { saveMemberMessage, type SavedMemberMessage, testMemberMessage } from "@/server/discord/welcome/member-message";
import { getRules, giveRoleIfButtonIsGone } from "@/server/discord/welcome/rules";

/** Saves the join message and its channel. The first channel also switches it on. */
export async function saveDiscordWelcome(input: z.input<typeof discordWelcomeSchema>): Promise<DiscordActionResult<SavedMemberMessage>> {
  return discordServerAction(
    input,
    { schema: discordWelcomeSchema, tag: "discord.welcome", failed: "Couldn't save your join message. Try again in a minute." },
    (active, form) => saveMemberMessage("welcome", active, form),
  );
}

/** Saves the leave message and its channel. The first channel also switches it on. */
export async function saveDiscordLeave(input: z.input<typeof discordLeaveSchema>): Promise<DiscordActionResult<SavedMemberMessage>> {
  return discordServerAction(
    input,
    { schema: discordLeaveSchema, tag: "discord.leave", failed: "Couldn't save your leave message. Try again in a minute." },
    (active, form) => saveMemberMessage("leave", active, form),
  );
}

/** Saves the boost message and its channel. The first channel also switches it on. */
export async function saveDiscordBoost(input: z.input<typeof discordBoostSchema>): Promise<DiscordActionResult<SavedMemberMessage>> {
  return discordServerAction(
    input,
    { schema: discordBoostSchema, tag: "discord.boost", failed: "Couldn't save your boost message. Try again in a minute." },
    (active, form) => saveMemberMessage("boost", active, form),
  );
}

const NOT_POSTED = "Your rules aren't in Discord the way they're saved here. Post them on the Rules page first, then save this.";

/**
 * Saves the role for new members and when they get it. The button under the
 * rules is put in Discord right here, and only when the bot confirms that does
 * the role wait for it: otherwise new members would never get one.
 */
export async function saveDiscordJoinRole(
  input: z.input<typeof discordJoinRoleSchema>,
): Promise<DiscordActionResult<{ botKnows: boolean; switchedOn: boolean }>> {
  return discordServerAction(
    input,
    { schema: discordJoinRoleSchema, tag: "discord.join-role", failed: "Couldn't save the role for new members. Try again in a minute." },
    async ({ server, settings }, { guildId, roleId, afterRules, buttonText }) => {
      if (settings.join_role_enabled && !roleId) throw new ActionError("Pick a role, or switch the role for new members off first.");
      if (roleId && roleId !== settings.join_role_id) {
        await checkRoleToGive(server, roleId);
        const rules = await listRoleRules(supabaseAdmin, guildId);
        if (roleId === settings.live_role_id || rules.some((rule) => rule.role_id === roleId)) throw new ActionError(ROLE_FROM_TWITCH);
      }

      const text = buttonText || null;
      const buttonChanges = afterRules !== waitsForRules(settings) || (afterRules && text !== settings.rules_button_text);
      const rules = buttonChanges ? await getRules(settings) : null;
      const channelId = rules && messageStatus(rules) === "posted" ? rules.channel_id : null;
      // Posting sends what is saved, so text that isn't in Discord yet would go along unasked.
      if (buttonChanges && afterRules && !channelId) throw new ActionError(NOT_POSTED);
      if (channelId) countSend(guildId);

      const switchedOn = roleId !== null && settings.join_role_id === null && !settings.join_role_enabled;
      const saved = await saveDiscordSettings(settings, {
        join_role_id: roleId,
        join_role_after_rules: afterRules,
        rules_button_text: text,
        ...(switchedOn ? { join_role_enabled: true } : {}),
      });

      if (rules && channelId) {
        const answer = await discordBot.publishMessage(guildId, rules.id, { channelId });
        // Without the button nobody could agree. One that should be gone and isn't still gives the role, so that's fine.
        if (!answer.ok && afterRules) {
          await saveDiscordSettings(saved.settings, {
            join_role_after_rules: settings.join_role_after_rules,
            rules_button_text: settings.rules_button_text,
            join_role_enabled: settings.join_role_enabled,
          });
          await giveRoleIfButtonIsGone(settings, rules.id);
          revalidatePath(discordServerPath(guildId), "layout");
          throw new ActionError(`The bot couldn't put the button under your rules, so nothing changed for new members. ${answer.error}`);
        }
      }
      revalidatePath(discordServerPath(guildId), "layout");
      return { botKnows: saved.botKnows, switchedOn };
    },
  );
}

/** Keeps the rules for the first time, as a message of their own. Nothing goes to Discord. `refused`: nothing is saved, and which field has to change. */
export async function startDiscordRules(
  input: z.input<typeof startRulesSchema>,
): Promise<DiscordActionResult<{ refused: Refusal } | { refused: null; id: string }>> {
  return discordServerAction(
    input,
    { schema: startRulesSchema, tag: "discord.rules.start", failed: "Couldn't save your rules. Try again in a minute." },
    async (active, { guildId, channelId, message }, auth) => {
      const { server, settings } = active;
      if (settings.rules_message_id) throw new ActionError("You already have rules. Reload the page to see them.");
      const refused =
        (await refuseDraft({ active, auth, message, saved: { draft: null } })) ?? (channelId ? await refuseChannel(server, channelId, message) : null);
      if (refused) return { refused };

      const id = await createBuiltMessage(supabaseAdmin, guildId, { name: "Rules", draft: message });
      await saveBuiltMessageDraft(supabaseAdmin, guildId, id, { draft: message, draft_channel_id: channelId, draft_create_channel: false });
      await saveDiscordSettings(settings, { rules_message_id: id });
      await tellAboutRoles(guildId, message);
      revalidateMessages(guildId);
      return { refused: null, id };
    },
  );
}

/** Makes a message they already have the rules, or none. The messages themselves stay as they are. */
export async function pickDiscordRules(input: z.input<typeof pickRulesSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: pickRulesSchema, tag: "discord.rules.pick", failed: "Couldn't change which message has your rules. Try again in a minute." },
    async ({ settings }, { guildId, messageId }) => {
      if (messageId) {
        await getMessage(guildId, messageId);
        const times = await listMessageSchedules(supabaseAdmin, guildId);
        if (times.some((time) => time.message_id === messageId)) {
          throw new ActionError("That message goes out by itself at set times, so it can't be your rules. Pick another one, or take its times off first.");
        }
      }
      const before = waitsForRules(settings) ? await getRules(settings) : null;
      await saveDiscordSettings(settings, { rules_message_id: messageId, join_role_after_rules: false });
      // Takes the button off the old one. If that doesn't work it only gives the role they'd get anyway.
      if (before?.channel_id && messageStatus(before) === "posted") {
        await discordBot.publishMessage(guildId, before.id, { channelId: before.channel_id });
      }
      revalidateMessages(guildId);
      return {};
    },
  );
}

const TEST_FAILED = "Couldn't send the test. Try again in a minute.";

/** Has the bot post the saved join message, as if the person who added the bot just joined. It pings nobody. */
export async function testDiscordWelcome(input: z.input<typeof discordServerSchema>): Promise<DiscordActionResult> {
  return discordServerAction(input, { schema: discordServerSchema.strict(), tag: "discord.welcome-test", failed: TEST_FAILED }, (active) =>
    testMemberMessage("welcome", active),
  );
}

/** The same with the leave message, as if they just left. */
export async function testDiscordLeave(input: z.input<typeof discordServerSchema>): Promise<DiscordActionResult> {
  return discordServerAction(input, { schema: discordServerSchema.strict(), tag: "discord.leave-test", failed: TEST_FAILED }, (active) =>
    testMemberMessage("leave", active),
  );
}

/** The same with the boost message, as if they just boosted. */
export async function testDiscordBoost(input: z.input<typeof discordServerSchema>): Promise<DiscordActionResult> {
  return discordServerAction(input, { schema: discordServerSchema.strict(), tag: "discord.boost-test", failed: TEST_FAILED }, (active) =>
    testMemberMessage("boost", active),
  );
}
