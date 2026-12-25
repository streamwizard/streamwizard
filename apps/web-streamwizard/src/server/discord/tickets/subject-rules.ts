import "server-only";

import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import type { TicketCategory, TicketCategoryRules } from "@repo/supabase/queries/tickets/config";
import type { TicketSubjectForm } from "@/schemas/discord/tickets";
import { checkChannel, checkPingInOwnChannel, checkRole } from "@/server/discord/servers/checked-ids";

/** Only the ones that weren't saved yet: a role that was deleted since doesn't stop somebody who saves something else. */
export async function checkNewRoles(server: DiscordServer, picked: readonly string[], saved: readonly string[] = []): Promise<void> {
  for (const id of picked) if (!saved.includes(id)) await checkRole(server, id);
}

/** Discord tells nobody about a ping that isn't allowed. */
async function checkNewPings(server: DiscordServer, picked: readonly string[], saved: readonly string[] = []): Promise<void> {
  for (const id of picked) if (!saved.includes(id)) await checkPingInOwnChannel(server, id);
}

export type SubjectOptions = Omit<TicketSubjectForm, "name" | "description" | "emoji" | "enabled" | "questions" | "opening">;

/** The options of a subject as the database has them, with every new role and place checked at Discord. */
export async function toSubjectRules(
  server: DiscordServer,
  options: SubjectOptions,
  saved: TicketCategory | undefined,
): Promise<TicketCategoryRules & Pick<TicketCategory, "discord_category_id">> {
  const place = options.discordCategoryId;
  await checkNewRoles(server, options.requiredRoleIds, saved?.required_role_ids);
  await checkNewRoles(server, options.staffRoleIds, saved?.staff_role_ids);
  if (place !== null && place !== saved?.discord_category_id) await checkChannel(server, place, ["category"]);
  await checkNewPings(server, options.pingRoleIds, saved?.ping_role_ids);
  return {
    required_role_ids: options.requiredRoleIds,
    cooldown_seconds: options.waitSeconds,
    member_limit: options.maxOpenPerMember,
    total_limit: options.maxOpenTogether,
    staff_role_ids: options.staffRoleIds,
    ping_role_ids: options.pingRoleIds,
    claiming_enabled: options.canTake,
    feedback_enabled: options.askRating,
    discord_category_id: place,
    channel_name_template: options.channelName,
    slowmode_seconds: options.slowModeSeconds,
  };
}
