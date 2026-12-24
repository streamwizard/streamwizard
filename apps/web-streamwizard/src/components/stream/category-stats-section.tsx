import { getCategoryStatsData } from "@/server/analytics/category-stats";
import { CategoryStatsTable } from "@/components/shared/stats/category-stats-table";
import { orNull } from "@/lib/or-null";
import { SectionFailed } from "./section-failed";

interface CategoryStatsSectionProps {
  streamId: string;
  broadcasterId: string;
}

export async function CategoryStatsSection({ streamId, broadcasterId }: CategoryStatsSectionProps) {
  const segments = await orNull(getCategoryStatsData(streamId, broadcasterId), "dashboard.category-stats");
  if (!segments) return <SectionFailed name="Your category stats" />;

  return <CategoryStatsTable segments={segments} />;
}
