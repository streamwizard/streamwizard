import { Events } from "discord.js";
import { env } from "@/lib/env";
import { reconcileVoiceSessions } from "@/lib/activity/activity-tracker";
import { startAnnouncementScheduler } from "../lib/announcements/scheduler";
import { startLogWorker } from "../lib/log-channel/worker";
import { reconcileOpenTickets } from "@/lib/tickets/transcript/reconcile";
import { startTicketSweeper } from "@/lib/tickets/automation/sweeper";
import { reconcileTempChannels } from "../lib/voice/lifecycle";
import { reportError } from "@repo/sentry";
import { startHistory } from "@/modules/analytics/history";
import { startAnalytics } from "@/modules/analytics/jobs";
import { startCommandSync } from "@/modules/commands/sync";
import { startBirthdays } from "@/modules/birthdays/jobs";
import { startInviteChecks } from "@/modules/invites/checks";
import { startMessageSchedules } from "@/modules/message-schedules/jobs";
import { startLeaverChecks } from "@/modules/privacy/leavers";
import { startQueueRounds } from "@/modules/queue/jobs";
import { startServerChecks } from "@/modules/servers/lifecycle/server-checks";
import type { BotEvent } from "../types/discord";

export default {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    console.log(`[discord] Logged in as ${client.user.tag}`);
    if (!env.DISCORD_GUILD_ID) console.warn("[discord] DISCORD_GUILD_ID is not set: every server that no streamer added counts as our own");

    // Close any voice sessions left open by a previous run and start fresh ones
    // for members currently in voice.
    try {
      await reconcileVoiceSessions(client);
    } catch (error) {
      reportError(error, "discord-bot ready: reconcile voice sessions");
    }

    // Delete temp voice channels that emptied while the bot was down, forget
    // the ones that are gone, and seat anyone waiting in a lobby. Off the
    // ready path: it can create and delete channels.
    void reconcileTempChannels(client).catch((error) => reportError(error, "discord-bot ready: reconcile voice channels"));

    // The slash commands of every server the bot is in.
    startCommandSync(client);

    // Streamers' servers: who is gone, who is new, and the first pass of what is switched on.
    startServerChecks(client);

    // The invite links of servers that count who comes in through them.
    startInviteChecks(client);

    // Post platform events (new users, Discord links, deletions, ...) to the log channel.
    await startLogWorker(client);

    // Send announcements staff scheduled in web-admin when their time comes.
    startAnnouncementScheduler(client);

    // Send the timed messages of streamers' servers.
    startMessageSchedules(client);

    // The viewer queues of streamers: their cards, and who is up.
    startQueueRounds(client);
    // Say whose birthday it is, in the morning of each server.
    startBirthdays(client);

    // Add up how busy the servers are that want to know.
    startAnalytics(client);
    startHistory(client);

    // Forget who left our own server while the bot was away.
    startLeaverChecks(client);

    // Fill whatever the ticket archive missed while the bot was down, and
    // close tickets whose channel is gone. Off the ready path: it walks
    // channels. The stale sweeper starts once that has run, so it never
    // reminds a ticket the reconcile is about to close.
    void reconcileOpenTickets(client)
      .catch((error) => reportError(error, "discord-bot ready: reconcile tickets"))
      .finally(() => startTicketSweeper(client));
  },
} satisfies BotEvent<typeof Events.ClientReady>;
