import Link from "next/link";
import { ArrowLeft, Smartphone } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui";
import { requireProductAccess } from "@/lib/require-product-access";
import { listIngestKeys } from "@/actions/irl/ingest-keys";
import { createAdminClient } from "@repo/supabase/next/admin";
import { getPublicIngestHost } from "@repo/supabase/queries/ingest/nodes";
import { IngestLiveStats } from "@/components/irl/ingest-live-stats";
import { IngestKeysSection } from "@/components/irl/ingest-keys-section";
import { FeatureDisabledBanner } from "@/components/shared/feature-disabled-banner";
import { env } from "@/lib/env";

export default async function IrlIngestPage() {
  const access = await requireProductAccess("cloud_obs");

  const [{ data: keys }, nodeHost] = await Promise.all([
    listIngestKeys(),
    getPublicIngestHost(createAdminClient()),
  ]);

  // Newest linked node with a public host, then env. null = no server set up: the page says so.
  const ingestHost = nodeHost ?? env.NEXT_PUBLIC_INGEST_HOST ?? null;

  return (
    <div className="w-full max-w-7xl space-y-8">
      <div className="max-w-2xl space-y-1">
        <Link
          href="/dashboard/irl/obs"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Cloud OBS
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Stream keys</h1>
        <p className="text-muted-foreground text-sm">Send your IRL stream from another app to StreamWizard.</p>
      </div>

      <Alert className="max-w-2xl">
        <Smartphone />
        <AlertTitle>Streaming with the StreamWizard Live app?</AlertTitle>
        <AlertDescription>Just log in. No key or URL needed.</AlertDescription>
      </Alert>

      {!access.canInteract && <FeatureDisabledBanner />}

      <IngestKeysSection
        initialKeys={keys ?? []}
        ingestHost={ingestHost}
        canInteract={access.canInteract}
        liveStats={<IngestLiveStats />}
      />
    </div>
  );
}
