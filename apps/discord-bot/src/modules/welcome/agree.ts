import { ButtonStyle, ComponentType, type ButtonInteraction } from "discord.js";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import type { ExtraActionRow } from "@/lib/built-message";
import { giveLinkRole } from "@/modules/invites/link-role";
import { answerPress, PRESS_FAILED } from "@/modules/role-buttons/answer-press";
import { changeRole } from "@/modules/roles/change-role";
import { agreedToRules } from "@/modules/workflows/members";
import { setJoinRoleProblem, type JoinRoleSettings } from "./join-role";

// The button under the rules of a streamer's server. Whoever presses it gets
// the join role and keeps it: a second press takes nothing away, unlike a role
// button. It holds no role itself, so another role counts for the button that
// is already in Discord.

export const AGREE_BUTTON_ID = "rules:agree";
const DEFAULT_TEXT = "I agree";

const ANSWERS = {
  no_role: "Thanks for reading the rules.",
  has_role: "You already agreed. You have your role.",
  not_allowed: "Thanks! The bot can't give you your role right now. Let the people who run this server know.",
} as const;

type RulesSettings = Pick<DiscordServerSettings, "rules_message_id" | "join_role_after_rules" | "rules_button_text">;

/** What goes under this message, when it is the rules and the join role waits for them. */
export function agreeRows(messageId: string, settings: RulesSettings | null): ExtraActionRow[] {
  if (!settings?.join_role_after_rules || settings.rules_message_id !== messageId) return [];
  return [
    {
      type: ComponentType.ActionRow,
      components: [
        {
          type: ComponentType.Button,
          custom_id: AGREE_BUTTON_ID,
          label: settings.rules_button_text ?? DEFAULT_TEXT,
          style: ButtonStyle.Success,
        },
      ],
    },
  ];
}

/**
 * Somebody agrees to the rules. The button works as long as it is in Discord,
 * also when the role no longer waits for it: then it gives what they would have
 * got by joining.
 */
export async function handleAgree(interaction: ButtonInteraction, settings: JoinRoleSettings): Promise<void> {
  const { join_role_enabled: isOn, join_role_id: roleId, live_role_id: liveRoleId } = settings;
  await answerPress(interaction, roleId ?? AGREE_BUTTON_ID, async ({ guild, member }) => {
    // Also for somebody who had the join role already: the link they came in with can have one too.
    if (!member.pending) giveLinkRole(member, liveRoleId);
    // Discord sends the member along with the press, so these are their roles at that moment.
    if (isOn && roleId && member.roles.cache.has(roleId)) return ANSWERS.has_role;
    agreedToRules(member);
    if (!isOn) return ANSWERS.no_role;
    const outcome = roleId ? await changeRole(member, roleId, "give", { reason: "Agreed to the rules", liveRoleId }) : "no_role_chosen";
    if (outcome === "left") return PRESS_FAILED;
    await setJoinRoleProblem(guild.id, outcome === "done" ? null : outcome);
    return outcome === "done" ? `Thanks! You have the <@&${roleId}> role now.` : ANSWERS.not_allowed;
  });
}
