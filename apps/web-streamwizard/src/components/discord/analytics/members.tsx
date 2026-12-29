import { reportError } from "@repo/sentry";
import { Card } from "@repo/ui/components/ui/card";
import { Skeleton } from "@repo/ui/components/ui/skeleton";
import type { AnalyticsView } from "@/lib/discord/analytics/periods";
import { loadMembers } from "@/server/discord/analytics/members";
import { cn } from "@/lib/utils";
import type { ActiveServer } from "@/server/discord/servers/page";
import { AnalyticsFailed } from "./load-failed";
import { MembersContent, type MembersContentProps } from "./members-content";

interface MembersProps extends Pick<MembersContentProps, "messages" | "total" | "since" | "className"> {
  access: ActiveServer;
  view: AnalyticsView;
}

/** The most active members. Only drawn when the streamer counts per member. */
export async function Members({ access: { server, settings }, view, ...numbers }: MembersProps) {
  const guildId = server.guild_id;
  const loaded = await loadMembers(guildId, view, settings.analytics_time_zone).catch((error: unknown) => {
    reportError(error, "discord.analytics.members", { guildId });
    return null;
  });
  if (!loaded) return <AnalyticsFailed className={numbers.className} />;
  return <MembersContent guildId={guildId} view={view} fromPage={loaded} leaderboardOn={settings.analytics_leaderboard_enabled} {...numbers} />;
}

export const MembersLoading = ({ className }: { className?: string }) => (
  <Card role="status" aria-label="Loading the most active members" className={cn("p-4", className)}>
    <Skeleton className="h-64" />
  </Card>
);
