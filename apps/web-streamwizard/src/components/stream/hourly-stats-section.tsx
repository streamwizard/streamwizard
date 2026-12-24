import { getHourlyViewerStatsData } from "@/server/analytics/hourly-stats";
import { HourlyViewerChart } from "@/components/shared/stats/hourly-viewer-chart";
import { orNull } from "@/lib/or-null";
import { SectionFailed } from "./section-failed";

interface HourlyStatsSectionProps {
  streamId: string;
  broadcasterId: string;
  streamStartedAt: string;
}

export async function HourlyStatsSection({
  streamId,
  broadcasterId,
  streamStartedAt,
}: HourlyStatsSectionProps) {
  const hourly = await orNull(getHourlyViewerStatsData(streamId, broadcasterId, streamStartedAt), "dashboard.hourly-stats");
  if (!hourly) return <SectionFailed name="Your hourly stats" />;

  return <HourlyViewerChart hourlyStats={hourly} />;
}
