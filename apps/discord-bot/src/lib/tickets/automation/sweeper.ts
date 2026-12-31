import type { Client, Guild } from "discord.js";
import { parseTicketMessages, replaceVariables, type VariableValues } from "@repo/discord-message";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import {
  claimStaleWarning,
  clearStaleWarning,
  listOpenTicketsForSweep,
  setStaleClosesAt,
  type SweepTicketRow,
} from "@repo/supabase/queries/tickets/sweep";
import { getTicketByChannelId, type DiscordTicket } from "@repo/supabase/queries/tickets/tickets";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import { guildVariableValues } from "@/lib/built-message";
import { reconcileTicketTranscript } from "@/lib/tickets/transcript/ticket-transcript";
import { finalizeTicketClose } from "@/lib/tickets/close/close";
import { expireCloseRequest } from "@/lib/tickets/close/close-request";
import { getTicketConfig, type TicketConfig } from "@/lib/tickets/config";
import { recordTicketEvent } from "@/lib/tickets/events";
import { CONTENT_MAX, cutFilledText } from "@/lib/tickets/fit-text";
import { ticketVariableValues } from "@/lib/tickets/intro";
import { isOpenerDeleted, openerMention } from "@/lib/tickets/opener";
import { findTicketChannel } from "@/lib/tickets/unknown-channel";
import { closeHours, selectDueTickets, type SweepSettings } from "@/lib/tickets/automation/sweep-rules";
import { mayFinish, readServerAccess } from "@/modules/servers/access";

// The stale sweeper. Every few minutes, per server: tickets nobody has written
// in for `stale_after_hours` get a reminder; tickets whose reminder has stood
// unanswered for `auto_close_after_hours` are closed as inactivity. Only a
// reminder that said so counts: when closing was off at the time, there is one
// more first, and a shorter time never makes it sooner than the reminder said.
//
// Restart-safe by construction. The reminder is claimed with a conditional
// UPDATE before anything is posted, and given back when Discord doesn't take
// it. When the ticket closes is saved after Discord has it, so a ticket never
// closes on a reminder nobody saw. The close goes through finalizeTicketClose,
// whose own UPDATE only wins while the ticket is still open. A run that dies
// halfway leaves at most a reminder that is said twice. The pure decisions are
// in sweep-rules.ts.

const HOUR_MS = 60 * 60 * 1000;
const TICK_MS = 5 * 60 * 1000;

let loop: WorkLoop | null = null;

function sweepSettings(config: TicketConfig): SweepSettings | null {
  if (!config.settings) return null;
  return {
    staleAfterHours: config.settings.stale_after_hours,
    autoCloseAfterHours: config.settings.auto_close_after_hours,
  };
}

/** What the reminder texts may mention. The opener may have left; their mention still renders. */
async function staleVariables(
  guild: Guild,
  ticket: DiscordTicket,
  config: TicketConfig,
  { staleAfterHours, autoCloseAfterHours }: SweepSettings,
): Promise<VariableValues> {
  const member = await guild.members.fetch(ticket.opener_discord_user_id).catch(() => null);
  return {
    ...guildVariableValues(guild),
    ...ticketVariableValues(ticket, config),
    "member.mention": openerMention(ticket),
    "member.name": member?.displayName ?? ticket.opener_name ?? "there",
    "stale.hours": String(staleAfterHours ?? ""),
    "close.hours": String(autoCloseAfterHours ?? ""),
  };
}

async function warnTicket(guild: Guild, row: SweepTicketRow, config: TicketConfig, settings: SweepSettings): Promise<void> {
  const [ticket, channel] = await Promise.all([getTicketByChannelId(supabase, row.channel_id), findTicketChannel(guild, row.channel_id)]);
  if (!ticket) return;
  // Claim first: whoever wins this UPDATE posts; everyone else sees false.
  const at = new Date();
  if (!(await claimStaleWarning(supabase, row, at))) return;

  if (channel) {
    try {
      const messages = parseTicketMessages(config.settings?.messages);
      const template = settings.autoCloseAfterHours ? messages.closingSoon : messages.staleWarning;
      const content = replaceVariables(template, await staleVariables(guild, ticket, config, settings));
      await channel.send({
        content: cutFilledText(content, CONTENT_MAX),
        allowedMentions: { parse: [], users: isOpenerDeleted(ticket) ? [] : [ticket.opener_discord_user_id] },
      });
    } catch (error) {
      // Nobody saw it, so it doesn't count: the next pass tries again.
      await clearStaleWarning(supabase, row.id);
      throw error;
    }
  }
  // Only now: a claim that a stop or an error left behind gets its reminder first, and never closes the ticket.
  if (settings.autoCloseAfterHours) {
    await setStaleClosesAt(supabase, row.id, { at, closesAt: new Date(at.getTime() + settings.autoCloseAfterHours * HOUR_MS) });
  }
  // A channel deleted by hand is closed by the startup reconcile; the claim stands so it isn't retried every tick.
  if (!channel) return;
  await recordTicketEvent(guild, ticket, "stale_warned", null, "system", {
    detail: { stale_hours: settings.staleAfterHours, auto_close_hours: settings.autoCloseAfterHours },
  });
}

/** Saves and closes one ticket. False when it is gone, or the channel holds an answer to the reminder after all. */
async function closeStaleTicket(guild: Guild, row: SweepTicketRow, now: Date): Promise<boolean> {
  const [ticket, channel] = await Promise.all([getTicketByChannelId(supabase, row.channel_id), findTicketChannel(guild, row.channel_id)]);
  if (!ticket || ticket.status !== "open") return false;
  if (!channel) return false;

  // Like every close: the conversation is saved first, or the ticket stays open.
  const messageCount = await reconcileTicketTranscript(channel, ticket);
  const config = await getTicketConfig(guild.id);
  const settings = sweepSettings(config);
  if (!settings) return false;
  const variables = await staleVariables(guild, ticket, config, settings);
  // That took a while. Saving it can bring in a message the live archive missed,
  // somebody can have written, and the settings can have changed: decide again
  // on the ticket and the settings as they are now, last of all.
  const saved = await getTicketByChannelId(supabase, row.channel_id);
  if (!saved || selectDueTickets(settings, [saved], now).close.length === 0) return false;

  const waited = settings.autoCloseAfterHours && closeHours(saved, settings.autoCloseAfterHours);
  const reason = replaceVariables(parseTicketMessages(config.settings?.messages).autoClosed, {
    ...variables,
    "close.hours": String(waited ?? ""),
  });
  const closed = await finalizeTicketClose(guild, ticket, {
    code: "inactivity",
    reason: cutFilledText(reason, 1000),
    actor: null,
    source: "system",
    channel,
    messageCount,
  });
  return closed !== null;
}

/** One pass over one server. Each ticket's failure is reported and the rest still get their turn. */
export async function sweepGuildTickets(
  guild: Guild,
  now = new Date(),
): Promise<{ warned: number; closed: number; expired: number }> {
  const config = await getTicketConfig(guild.id);
  const settings = sweepSettings(config);
  const result = { warned: 0, closed: 0, expired: 0 };
  // Nothing to sweep for: no timers and no close requests to let expire.
  if (!settings || (!settings.staleAfterHours && config.settings?.close_mode !== "request")) return result;

  const plan = selectDueTickets(settings, await listOpenTicketsForSweep(supabase, guild.id), now);
  for (const row of plan.expire) {
    try {
      if (await expireCloseRequest(guild, row.channel_id)) result.expired++;
    } catch (error) {
      reportError(error, "discord-bot tickets: expire close request", { ticketId: row.id, ticketNumber: row.ticket_number });
    }
  }
  for (const row of plan.warn) {
    try {
      await warnTicket(guild, row, config, settings);
      result.warned++;
    } catch (error) {
      reportError(error, "discord-bot tickets: stale warning", { ticketId: row.id, ticketNumber: row.ticket_number });
    }
  }
  for (const row of plan.close) {
    try {
      if (await closeStaleTicket(guild, row, now)) result.closed++;
    } catch (error) {
      reportError(error, "discord-bot tickets: auto-close", { ticketId: row.id, ticketNumber: row.ticket_number });
    }
  }
  return result;
}

async function sweep(client: Client<true>, signal: AbortSignal): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    if (signal.aborted) return;
    if (!mayFinish(await readServerAccess(guild.id))) continue;
    try {
      const { warned, closed, expired } = await sweepGuildTickets(guild);
      if (warned || closed || expired) {
        console.log(`[tickets] Sweep in ${guild.name}: ${warned} reminded, ${closed} closed for inactivity, ${expired} close requests expired`);
      }
    } catch (error) {
      reportError(error, "discord-bot tickets: sweep", { guildId: guild.id });
    }
  }
}

export function startTicketSweeper(client: Client<true>): void {
  if (loop) return;
  loop = startWorkLoop({
    intervalMs: TICK_MS,
    pass: (signal) => sweep(client, signal),
    onError: (error) => reportError(error, "discord-bot tickets: sweeper"),
  });
  console.log("[tickets] Stale sweeper started");
}

/** Stops the loop and waits for a pass in progress to finish its current ticket. */
export async function stopTicketSweeper(): Promise<void> {
  await loop?.stop();
  loop = null;
}
