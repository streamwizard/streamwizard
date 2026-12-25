import { DiscordAPIError, RESTJSONErrorCodes, type Guild } from "discord.js";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { listTicketPanels, type DiscordTicketPanel } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { isActiveCategory, type TicketCategory } from "@repo/supabase/queries/tickets/config";
import type { DiscordTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { getTicketConfig } from "@/lib/tickets/config";
import { findTicketPlace, TO_RUN_TICKETS } from "@/lib/tickets/open/place";
import { findOldChannel } from "@/modules/messages/post-channel";
import { getServerAccess, mayStart } from "@/modules/servers/access";
import { categoriesOnPanel, readPanelDesign } from "@/modules/ticket-panels/panel-content";
import { replaceTicketProblems, showTicketProblem, type TicketProblem } from "@/modules/ticket-panels/problems";
import { postProblem } from "@/modules/welcome/post-place";

// Whether tickets can work in a streamer's server, so the dashboard says what
// is missing before a member finds out by pressing the button.

type Settings = Pick<DiscordTicketSettings, "staff_role_id" | "category_id">;

function findStaffProblems(guild: Guild, staffRoleId: string | null): TicketProblem[] {
  if (!staffRoleId) return [{ code: "no_staff_role" }];
  return guild.roles.cache.has(staffRoleId) ? [] : [{ code: "staff_role_gone" }];
}

/** Where the channels go: once for the server, and once for each category that has a place of its own. */
function findPlaceProblems(guild: Guild, settings: Settings, categories: TicketCategory[]): TicketProblem[] {
  const active = categories.filter(isActiveCategory);
  const withOwnPlace = active.filter((category) => category.discord_category_id !== null);
  const oneOfTheRest = active.find((category) => category.discord_category_id === null);
  return [...(oneOfTheRest ? [oneOfTheRest] : []), ...withOwnPlace].flatMap((category) => findPlaceProblem(guild, settings, category, TO_RUN_TICKETS));
}

/** About the category when it has a place of its own, about tickets as a whole when it uses the server's. */
function findPlaceProblem(guild: Guild, settings: Settings, category: TicketCategory, needed?: typeof TO_RUN_TICKETS): TicketProblem[] {
  const place = findTicketPlace(guild, settings, category, needed);
  if ("parentId" in place) return [];
  const subjectId = category.discord_category_id === null ? undefined : category.id;
  return [{ code: place.problem, subjectId, ...("missing" in place && { missing: place.missing }) }];
}

/** What stands in the way of a ticket in this category now. The dashboard shows it too. Null: nothing. */
export async function findOpeningProblem(guild: Guild, settings: Settings, category: TicketCategory): Promise<TicketProblem["code"] | null> {
  const [problem] = [...findStaffProblems(guild, settings.staff_role_id), ...findPlaceProblem(guild, settings, category)];
  if (!problem) return null;
  await showTicketProblem(guild.id, problem).catch((error) => reportError(error, "discord-bot tickets: show problem", { guildId: guild.id }));
  return problem.code;
}

/** Whether a posted panel is still in Discord. One the bot may not look at counts as there. Throws when Discord didn't say. */
export async function isPosted(guild: Guild, channelId: string, messageIds: readonly string[]): Promise<boolean> {
  const channel = await findOldChannel(guild, channelId);
  if (channel === "hidden") return true;
  // Its last message has the button.
  const last = messageIds.at(-1);
  if (!channel || last === undefined) return false;
  try {
    // Not what the bot remembers: it can have missed that somebody deleted it.
    await channel.messages.fetch({ message: last, force: true });
    return true;
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage) return false;
    if (postProblem(error) === "missing_permission") return true;
    throw error;
  }
}

async function findPanelProblems(guild: Guild, panels: readonly DiscordTicketPanel[], categories: TicketCategory[]): Promise<TicketProblem[]> {
  const problems: TicketProblem[] = [];
  for (const panel of panels) {
    // One that was never posted, or was taken away, is nobody's problem yet.
    if (panel.channel_id === null) continue;
    if (!(await isPosted(guild, panel.channel_id, panel.message_ids))) problems.push({ code: "panel_gone", subjectId: panel.id });
    if (!readPanelDesign(panel)) problems.push({ code: "panel_unreadable", subjectId: panel.id });
    if (categoriesOnPanel(panel, categories).length === 0) problems.push({ code: "panel_empty", subjectId: panel.id });
  }
  return problems;
}

/**
 * Whether tickets can work in this server, after something was saved and once
 * in a while: writes down what is wrong now and clears what isn't any more.
 * Where nobody can open a ticket, nothing is wrong either.
 */
export async function checkTickets(guild: Guild): Promise<void> {
  if (!mayStart(await getServerAccess(guild.id), "tickets")) return replaceTicketProblems(guild.id, []);

  const [{ settings, categories }, panels] = await Promise.all([getTicketConfig(guild.id), listTicketPanels(supabase, guild.id)]);
  if (!settings) return;
  await replaceTicketProblems(guild.id, [
    ...findStaffProblems(guild, settings.staff_role_id),
    ...findPlaceProblems(guild, settings, categories),
    ...(await findPanelProblems(guild, panels, categories)),
  ]);
}
