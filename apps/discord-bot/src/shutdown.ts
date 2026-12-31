import { shutdownTracker } from "@/lib/activity/activity-tracker";
import { stopAnnouncementScheduler } from "@/lib/announcements/scheduler";
import { stopLogWorker } from "@/lib/log-channel/worker";
import { stopTicketSweeper } from "@/lib/tickets/automation/sweeper";
import { stopHistory } from "@/modules/analytics/history";
import { stopAnalytics } from "@/modules/analytics/jobs";
import { stopInvites } from "@/modules/invites/checks";
import { stopMessageSchedules } from "@/modules/message-schedules/jobs";
import { stopLeaverChecks } from "@/modules/privacy/leavers";
import { stopQueueRounds } from "@/modules/queue/jobs";
import { stopServerChecks } from "@/modules/servers/lifecycle/server-checks";
import { finishMemberPosts } from "@/modules/welcome/member-post";

/** Docker ends the bot 10 seconds after it asks it to stop, and events and errors still have to be sent after this. */
const STOP_MS = 3_000;

/**
 * Stops every job. The ones that go through all servers finish the server
 * they are at, which can take long when Discord is slow. So they stop next to
 * what only our own server has, and get a few seconds: what they leave is
 * picked up after the next start. `requests` resolves when the dashboards have
 * their answers. They get the same seconds: a message that was just posted
 * still has to be saved, or the next try posts it twice. So do the join, leave
 * and boost messages that wait for their turn.
 */
export async function stopJobs(requests: Promise<void>): Promise<void> {
  const everyServer = Promise.allSettled([requests, stopServerChecks(), stopTicketSweeper(), stopMessageSchedules(), stopQueueRounds(), stopInvites(), stopAnalytics(), stopHistory(), stopLeaverChecks(), finishMemberPosts()]);
  // Closes open voice sessions, so nobody loses the time they spent there. Next
  // to the others: a post that Discord doesn't answer can take a while.
  await Promise.all([shutdownTracker(), stopLogWorker(), stopAnnouncementScheduler()]);
  await Promise.race([everyServer, Bun.sleep(STOP_MS)]);
}
