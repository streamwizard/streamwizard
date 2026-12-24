import { Activity } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@repo/ui/components/ui/card";
import { getActivityFeedData } from "@/server/analytics/activity-feed";
import { orNull } from "@/lib/or-null";
import { ActivityFeedClient } from "./activity-feed-client";
import { SectionFailed } from "./section-failed";

interface ActivityFeedSectionProps {
  streamId: string;
  broadcasterId: string;
  isLive: boolean;
  streamStartedAt: string | null;
}

export async function ActivityFeedSection({
  streamId,
  broadcasterId,
  isLive,
  streamStartedAt,
}: ActivityFeedSectionProps) {
  const events = await orNull(getActivityFeedData(streamId, broadcasterId), "dashboard.activity-feed");
  if (!events) return <SectionFailed name="Your activity feed" />;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Activity className="h-4 w-4" />
          Activity feed
          {isLive && (
            <span className="ml-auto flex items-center gap-1.5 text-xs font-normal text-green-400">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-green-400" />
              Live
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ActivityFeedClient initialEvents={events} streamStartedAt={streamStartedAt} isLive={isLive} />
      </CardContent>
    </Card>
  );
}
