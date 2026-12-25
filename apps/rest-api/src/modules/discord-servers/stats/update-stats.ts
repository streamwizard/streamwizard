import { DiscordApi, DiscordApiError, DiscordUnknownGuildError, getDiscordChannel, renameDiscordChannel } from "@repo/discord-api";
import { supabase } from "@repo/supabase";
import {
  claimStatChannelRename,
  type DiscordStatChannel,
  listStatChannelsToUpdate,
  saveStatChannelName,
  type StatChannelToUpdate,
} from "@repo/supabase/queries/discord/servers/stat-channels";
import { env } from "@/env";
import { askOnce } from "@/modules/discord-servers/ask-once";
import { canWait } from "@/modules/discord-servers/can-wait";
import { eachApart } from "@/modules/discord-servers/each-apart";
import { readOpenProblems } from "@/modules/discord-servers/open-problems";
import { readStatValue, type StatValue } from "@/modules/discord-servers/stats/read-value";

// Channels of a streamer's server whose name shows a number: followers,
// members, or whether they are live.

/**
 * Discord lets a channel be renamed twice in 10 minutes. A pass comes every 10
 * minutes; the minute less is for one that gets to a channel a bit sooner than
 * the pass before it did.
 */
const RENAME_PAUSE_MS = 9 * 60_000;

const DETAILS = {
  twitch_not_connected: "Your StreamWizard account has no Twitch channel. Connect Twitch in your settings.",
  twitch_login_expired: "Twitch no longer accepts your login. Reconnect Twitch in your settings.",
  missing_permission: "The bot can't rename this channel. Give it View Channel, Connect and Manage Channels there.",
  channel_gone: "This channel was deleted in Discord. Stop showing it here, and add another one.",
  name_refused: "Discord doesn't take this name. Change the text around the number.",
} as const;
const VALUE_PROBLEMS = ["twitch_not_connected", "twitch_login_expired"] as const;
const RENAME_PROBLEMS = ["missing_permission", "channel_gone", "name_refused"] as const;
type RenameProblem = (typeof RENAME_PROBLEMS)[number];

export async function updateStats(signal: AbortSignal): Promise<void> {
  const due = await listStatChannelsToUpdate(supabase, new Date(Date.now() - RENAME_PAUSE_MS));
  const guildIds = new Set(due.map(({ channel }) => channel.guild_id));
  if (env.DISCORD_GUILD_ID) guildIds.delete(env.DISCORD_GUILD_ID);
  await eachApart([...guildIds], (guildId) => guildId, { context: "discord-servers.stats", signal, inTurn: true }, (guildId) =>
    updateServer(guildId, due.filter(({ channel }) => channel.guild_id === guildId)),
  );
}

async function updateServer(guildId: string, channels: readonly StatChannelToUpdate[]): Promise<void> {
  const problems = await readOpenProblems(guildId, "stats", DETAILS);
  const readValue = askOnce((kind) => readStatValue(kind, guildId, channels[0]?.broadcasterId ?? null));
  const readChannelIds = askOnce(async () => new Set((await new DiscordApi({ guildId }).guilds.listChannels()).map(({ id }) => id)));

  async function update(channel: DiscordStatChannel): Promise<void> {
    const value: StatValue = await readValue(channel.kind);
    if ("problem" in value) return problems.showOnly(value.problem, VALUE_PROBLEMS, channel.id);
    await problems.over(VALUE_PROBLEMS, channel.id);

    const name = channel.template.replaceAll("{value}", value.text);
    // A channel with a problem gets its name again: only that shows whether it's solved.
    if (name === channel.last_name && !RENAME_PROBLEMS.some((code) => problems.has(code, channel.id))) return;
    try {
      if (!(await readChannelIds("all")).has(channel.channel_id)) return await showWhyMissing(channel);
      if (!(await claimStatChannelRename(supabase, channel))) return;
      await renameDiscordChannel(channel.channel_id, name, "Statistics channel");
    } catch (error) {
      const problem = problemOf(error);
      if (!problem) throw error;
      return problems.showOnly(problem, RENAME_PROBLEMS, channel.id);
    }
    await saveStatChannelName(supabase, channel.id, name);
    await problems.over(RENAME_PROBLEMS, channel.id);
  }

  /** Discord leaves out channels the bot can't see. One that it does see here is in another server, and not ours to rename. */
  async function showWhyMissing(channel: DiscordStatChannel): Promise<void> {
    await getDiscordChannel(channel.channel_id);
    await problems.showOnly("channel_gone", RENAME_PROBLEMS, channel.id);
  }

  let failure: unknown;
  for (const { channel } of channels) {
    try {
      await update(channel);
    } catch (error) {
      if (!canWait(error)) failure ??= error;
    }
  }
  if (failure) throw failure;
}

/** Null for an error that says nothing about the channel. */
function problemOf(error: unknown): RenameProblem | null {
  if (!(error instanceof DiscordApiError) || error instanceof DiscordUnknownGuildError) return null;
  if (error.kind === "not_allowed") return "missing_permission";
  if (error.kind === "gone") return "channel_gone";
  return error.kind === "refused" ? "name_refused" : null;
}
