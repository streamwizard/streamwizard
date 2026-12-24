import { shutdownTracker } from "@/lib/activity/activity-tracker";
import { stopAnnouncementScheduler } from "@/lib/announcements/scheduler";
import { stopLogWorker } from "@/lib/log-channel/worker";
import { stopTicketSweeper } from "@/lib/tickets/automation/sweeper";
import { stopInvites } from "@/modules/invites/checks";
import { stopMessageSchedules } from "@/modules/message-schedules/jobs";
import { stopServerChecks } from "@/modules/servers/lifecycle/server-checks";

/** Docker ends the bot 10 seconds after it asks it to stop, and events and errors still have to be sent after this. */
const STOP_MS = 3_000;

/**
 * Stops every job. The ones that go through all servers finish the server
 * they are at, which can take long when Discord is slow. So they stop next to
 * what only our own server has, and get a few seconds: what they leave is
 * picked up after the next start.
 */
export async function stopJobs(): Promise<void> {
  const everyServer = Promise.allSettled([stopServerChecks(), stopTicketSweeper(), stopMessageSchedules(), stopInvites()]);
  await stopLogWorker();
  await stopAnnouncementScheduler();
  // Closes open voice sessions, so nobody loses the time they spent there.
  await shutdownTracker();
  await Promise.race([everyServer, Bun.sleep(STOP_MS)]);
}
