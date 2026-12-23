import { ChannelType, type Client, type Guild, type TextChannel } from "discord.js";
import { parseTicketMessages, replaceVariables, type VariableValues } from "@repo/discord-message";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { claimStaleWarning, clearStaleWarning, listOpenTicketsForSweep, type SweepTicketRow } from "@repo/supabase/queries/tickets/sweep";
import { getTicketByChannelId, type DiscordTicket } from "@repo/supabase/queries/tickets/tickets";
import { guildVariableValues } from "@/lib/built-message";
import { reconcileTicketTranscript } from "@/lib/tickets/transcript/ticket-transcript";
import { finalizeTicketClose } from "@/lib/tickets/close/close";
import { expireCloseRequest } from "@/lib/tickets/close/close-request";
import { getTicketConfig, type TicketConfig } from "@/lib/tickets/config";
import { recordTicketEvent } from "@/lib/tickets/events";
import { ticketVariableValues } from "@/lib/tickets/intro";
import { isUnknownChannel } from "@/lib/tickets/unknown-channel";
import { selectDueTickets, type SweepSettings } from "@/lib/tickets/automation/sweep-rules";

// The stale sweeper. Every few minutes, per server: tickets nobody has written
// in for `stale_after_hours` get a reminder; tickets whose reminder has stood
// unanswered for `auto_close_after_hours` are closed as inactivity.
//
// Restart-safe by construction. The reminder is claimed with a conditional
// UPDATE (stale_warned_at IS NULL) before anything is posted, and given back
// when Discord doesn't take it, so a ticket never closes on a reminder nobody
// saw. The close goes through finalizeTicketClose, whose own UPDATE only wins
// while the ticket is still open. A run that dies halfway leaves nothing a
// second run would repeat. The pure decisions are in sweep-rules.ts.

const TICK_MS = 5 * 60 * 1000;

let stopped = true;
let loop: Promise<void> | null = null;
let wake: (() => void) | undefined;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      wake = undefined;
      resolve();
    }
    wake = done;
  });
}

function sweepSettings(config: TicketConfig): SweepSettings | null {
  if (!config.settings) return null;
  return {
    staleAfterHours: config.settings.stale_after_hours,
    autoCloseAfterHours: config.settings.auto_close_after_hours,
  };
}

/** What the reminder texts may mention. The opener may have left; their mention still renders. */
async function staleVariables(guild: Guild, ticket: DiscordTicket, config: TicketConfig, settings: SweepSettings): Promise<VariableValues> {
  const member = await guild.members.fetch(ticket.opener_discord_user_id).catch(() => null);
  return {
    ...guildVariableValues(guild),
    ...ticketVariableValues(ticket, config),
    "member.mention": `<@${ticket.opener_discord_user_id}>`,
    "member.name": member?.displayName ?? ticket.opener_name ?? "there",
    "stale.hours": String(settings.staleAfterHours ?? ""),
    "close.hours": String(settings.autoCloseAfterHours ?? ""),
  };
}

/** Null when the channel is gone. Throws when Discord couldn't say. */
async function ticketChannel(guild: Guild, channelId: string): Promise<TextChannel | null> {
  const channel = await guild.channels.fetch(channelId).catch((error: unknown) => {
    if (isUnknownChannel(error)) return null;
    throw error;
  });
  return channel?.type === ChannelType.GuildText ? channel : null;
}

async function warnTicket(guild: Guild, row: SweepTicketRow, config: TicketConfig, settings: SweepSettings): Promise<void> {
  const [ticket, channel] = await Promise.all([getTicketByChannelId(supabase, row.channel_id), ticketChannel(guild, row.channel_id)]);
  if (!ticket) return;
  // Claim first: whoever wins this UPDATE posts; everyone else sees false.
  if (!(await claimStaleWarning(supabase, row.id))) return;
  // A channel deleted by hand is closed by the startup reconcile; the claim stands so it isn't retried every tick.
  if (!channel) return;

  try {
    const messages = parseTicketMessages(config.settings?.messages);
    const template = settings.autoCloseAfterHours ? messages.closingSoon : messages.staleWarning;
    const content = replaceVariables(template, await staleVariables(guild, ticket, config, settings));
    await channel.send({
      content: content.slice(0, 2000),
      allowedMentions: { parse: [], users: [ticket.opener_discord_user_id] },
    });
  } catch (error) {
    // Nobody saw it, so it doesn't count: the next pass tries again.
    await clearStaleWarning(supabase, row.id);
    throw error;
  }
  await recordTicketEvent(guild, ticket, "stale_warned", null, "system", {
    detail: { stale_hours: settings.staleAfterHours, auto_close_hours: settings.autoCloseAfterHours },
  });
}

/** Saves and closes one ticket. False when it is gone, or the channel holds an answer to the reminder after all. */
async function closeStaleTicket(
  guild: Guild,
  row: SweepTicketRow,
  config: TicketConfig,
  settings: SweepSettings,
  now: Date,
): Promise<boolean> {
  const [ticket, channel] = await Promise.all([getTicketByChannelId(supabase, row.channel_id), ticketChannel(guild, row.channel_id)]);
  if (!ticket || ticket.status !== "open") return false;
  if (!channel) return false;

  // Like every close: the conversation is saved first, or the ticket stays open.
  const messageCount = await reconcileTicketTranscript(channel, ticket);
  // Saving it can bring in a message the live archive missed: decide again on the ticket as it is now.
  const saved = await getTicketByChannelId(supabase, row.channel_id);
  if (!saved || selectDueTickets(settings, [saved], now).close.length === 0) return false;

  const reason = replaceVariables(
    parseTicketMessages(config.settings?.messages).autoClosed,
    await staleVariables(guild, ticket, config, settings),
  );
  const closed = await finalizeTicketClose(guild, ticket, {
    code: "inactivity",
    reason: reason.slice(0, 1000),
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
      if (await closeStaleTicket(guild, row, config, settings, now)) result.closed++;
    } catch (error) {
      reportError(error, "discord-bot tickets: auto-close", { ticketId: row.id, ticketNumber: row.ticket_number });
    }
  }
  return result;
}

async function sweep(client: Client<true>): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    if (stopped) return;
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
  if (!stopped) return;
  stopped = false;
  loop = (async () => {
    while (!stopped) {
      await sweep(client);
      if (stopped) break;
      await sleep(TICK_MS);
    }
  })();
  console.log("[tickets] Stale sweeper started");
}

/** Stops the loop and waits for a pass in progress to finish its current ticket. */
export async function stopTicketSweeper(): Promise<void> {
  if (stopped) return;
  stopped = true;
  wake?.();
  await loop;
  loop = null;
}
