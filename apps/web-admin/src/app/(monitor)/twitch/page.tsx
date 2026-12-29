import { PageHeader } from "@/components/shared/page/page-header";
import { TwitchDashboard } from "@/components/twitch/twitch-dashboard";
import { fetchTwitchMetrics } from "@/lib/twitch/twitch-metrics";

export const dynamic = "force-dynamic";

export default async function TwitchPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Twitch API" description="The calls our services make to Twitch: how many, how they end, how long they take and how much of the rate limit is left." />
      <TwitchDashboard initialData={await fetchTwitchMetrics("24h", "1h")} />
    </div>
  );
}
