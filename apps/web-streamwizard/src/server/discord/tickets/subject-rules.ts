import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import type { TicketCategory, TicketCategoryRules } from "@repo/supabase/queries/tickets/config";
import { getTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { ActionError } from "@/lib/action-error";
import type { TicketSubjectForm } from "@/schemas/discord/tickets";
import { checkChannel, checkPing, checkRole } from "@/server/discord/servers/checked-ids";

/** Only the ones that weren't saved yet: a role that was deleted since doesn't stop somebody who saves something else. */
export async function checkNewRoles(server: DiscordServer, picked: readonly string[], saved: readonly string[] = []): Promise<void> {
  for (const id of picked) if (!saved.includes(id)) await checkRole(server, id);
}

/** Discord tells nobody about a ping that isn't allowed, so that is looked up where the ticket's channel goes. */
async function checkNewPings(server: DiscordServer, picked: readonly string[], saved: readonly string[], place: string | null): Promise<void> {
  const added = picked.filter((id) => !saved.includes(id));
  if (added.length === 0) return;
  const goesIn = place ?? (await getTicketSettings(supabaseAdmin, server.guild_id))?.category_id;
  if (!goesIn) throw new ActionError("Pick where the ticket channels go first, in the settings of this page.");
  for (const id of added) await checkPing(server, goesIn, id);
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
  await checkNewPings(server, options.pingRoleIds, saved?.ping_role_ids ?? [], place);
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
