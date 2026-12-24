import { getViewerChartData } from "@/server/analytics/viewer-chart";
import { ViewerCountChart } from "@/components/shared/stats/viewer-count-chart";
import { orNull } from "@/lib/or-null";
import { SectionFailed } from "./section-failed";

interface ViewerChartSectionProps {
  streamId: string;
  broadcasterId: string;
}

export async function ViewerChartSection({ streamId, broadcasterId }: ViewerChartSectionProps) {
  const chart = await orNull(getViewerChartData(streamId, broadcasterId), "dashboard.viewer-chart");
  if (!chart) return <SectionFailed name="Your viewer chart" />;
  const { viewerBuckets, subEvents, followEvents, clips } = chart;

  return (
    <ViewerCountChart
      viewerBuckets={viewerBuckets}
      subEvents={subEvents}
      followEvents={followEvents}
      clips={clips}
    />
  );
}
