import { LiveIndicator } from "@/components/shared/live-indicator";
import { PageHeader } from "@/components/shared/page/page-header";
import { ServiceStatusGrid } from "@/components/status/service-status-grid";
import { readServiceStatus } from "@/lib/status/service-status";

export const dynamic = "force-dynamic";

export default async function StatusPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Status" description="Every service alert-worker checks: how it is now, and how much of the time it was up.">
        <LiveIndicator />
      </PageHeader>
      <ServiceStatusGrid initial={await readServiceStatus()} />
    </div>
  );
}
