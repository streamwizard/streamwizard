import type { Guild } from "discord.js";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getTicketPanel, recordTicketPanelPost } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { createOneAtATime } from "@/lib/one-at-a-time";
import { saveAfterSend } from "@/lib/save-after-send";
import { getTicketConfig, invalidateTicketConfig, ticketsReady } from "@/lib/tickets/config";
import { panelRows } from "@/lib/tickets/panel/panel-rows";
import { postDesign, takeDownDesign } from "@/modules/messages/post-design";
import { refuse, type Refused } from "@/modules/messages/refusal";
import { forgetServerButtons } from "@/modules/role-buttons/designs";
import { categoriesOnPanel, readPanelDesign } from "@/modules/ticket-panels/panel-content";
import { panelControlIds } from "@/modules/ticket-panels/panel-ids";
import { clearPanelProblems } from "@/modules/ticket-panels/problems";

// Puts a ticket panel of a streamer's server in Discord, brings the posted one
// up to date, and takes it away. The row in discord_ticket_panels holds the
// design, the categories and which messages in Discord are its.

const BUSY = refuse("busy", "This panel is being posted right now. Give it a moment.");
const GONE = refuse("not_found", "That panel was deleted. Reload the page.");

const alone = createOneAtATime();

interface PanelOfServer {
  guild: Guild;
  /** The row in discord_ticket_panels. */
  panelId: string;
}

interface PublishPanelInput extends PanelOfServer {
  channelId: string;
  /** The account the server belongs to. */
  userId: string;
}

export type PublishPanelResult = { ok: true; channelId: string; messageIds: string[] } | Refused;

/** Posts the saved panel in the channel, or changes the one that is already there. In another channel, the old one goes. */
export const publishPanel = async (input: PublishPanelInput): Promise<PublishPanelResult> =>
  (await alone(input.panelId, () => publish(input))) ?? BUSY;

/** The panel as it goes out, or why it can't yet. */
async function readPanel(guildId: string, panelId: string) {
  // What was just saved counts, not what the bot still remembers.
  invalidateTicketConfig(guildId);
  const [panel, { settings, categories }] = await Promise.all([getTicketPanel(supabase, guildId, panelId), getTicketConfig(guildId)]);
  if (!panel) return GONE;
  if (!settings?.enabled) return refuse("other", "Tickets are off in this server. Switch them on, then publish the panel.");
  if (!ticketsReady(settings)) return refuse("other", "Pick the role that answers tickets first, then publish the panel.");
  const design = readPanelDesign(panel);
  if (!design) return refuse("design", "The bot can't read this panel. Save it again, then publish it.");
  const offered = categoriesOnPanel(panel, categories);
  if (offered.length === 0) return refuse("design", "Choose at least one ticket category that is switched on, then publish the panel.");
  return { ok: true, panel, design, rows: panelRows(design, offered, panelControlIds(panelId)) } as const;
}

async function publish({ guild, panelId, channelId, userId }: PublishPanelInput): Promise<PublishPanelResult> {
  const ready = await readPanel(guild.id, panelId);
  if (!ready.ok) return ready;
  const { panel, design, rows } = ready;

  const { refused, posted } = await postDesign({ guild, what: "panel", postedAt: panel, userId, channelId, design: design.message, extraRows: rows });
  if (!posted) return refused;

  const { channel, messageIds } = posted;
  // Nothing got through: then it isn't in that channel either.
  const post = messageIds.length > 0 ? { channelId: channel.id, messageIds } : null;
  let isThere = false;
  try {
    await saveAfterSend(async () => {
      isThere = await recordTicketPanelPost(supabase, guild.id, panelId, post);
    });
  } catch (error) {
    reportError(error, "discord-bot ticket panels: save", { guildId: guild.id });
    return refuse("other", `The panel is in #${channel.name}, but saving that here failed. Delete it in Discord, then publish it again.`);
  }
  if (!isThere) {
    // Somebody deleted the panel in the meantime, and nothing knows where it is any more.
    await takeDownDesign({ guild, what: "panel", postedAt: { channel_id: channel.id, message_ids: messageIds } });
    return GONE;
  }
  forgetServerButtons(guild.id);
  if (refused) return refused;
  await clearPanelProblems(guild.id, panelId);
  return { ok: true, channelId: channel.id, messageIds };
}

export type RemovePanelResult = { ok: true } | Refused;

/** Takes the panel out of Discord. The row stays, and can be published again. */
export const removePanel = async (input: PanelOfServer): Promise<RemovePanelResult> => (await alone(input.panelId, () => remove(input))) ?? BUSY;

async function remove({ guild, panelId }: PanelOfServer): Promise<RemovePanelResult> {
  const panel = await getTicketPanel(supabase, guild.id, panelId);
  if (!panel) return { ok: true };

  const refused = await takeDownDesign({ guild, what: "panel", postedAt: panel });
  if (refused) return refused;

  await recordTicketPanelPost(supabase, guild.id, panelId, null);
  forgetServerButtons(guild.id);
  await clearPanelProblems(guild.id, panelId);
  return { ok: true };
}
