import Link from "next/link";
import { ArrowLeft, Smartphone } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui";
import { requireProductAccess } from "@/lib/require-product-access";
import { listIngestKeys } from "@/actions/irl/ingest-keys";
import { createAdminClient } from "@repo/supabase/next/admin";
import { getActiveIngestNodeHosts } from "@repo/supabase/queries/ingest/nodes";
import { IngestLiveStats } from "@/components/irl/ingest-live-stats";
import { IngestKeysSection } from "@/components/irl/ingest-keys-section";
import { FeatureDisabledBanner } from "@/components/shared/feature-disabled-banner";
import { env } from "@/lib/env";

export default async function IrlIngestPage() {
  const access = await requireProductAccess("cloud_obs");

  const [{ data: keys }, nodeHosts] = await Promise.all([
    listIngestKeys(),
    getActiveIngestNodeHosts(createAdminClient()),
  ]);

  // Encoders push to the linked node's public domain (when ops has set one) or
  // its public IP, then env. null means no server is set up: the page says so.
  const ingestHost = nodeHosts?.public_hostname ?? nodeHosts?.public_ip ?? env.NEXT_PUBLIC_INGEST_HOST ?? null;

  return (
    <div className="w-full max-w-2xl space-y-6">
      <div className="space-y-1">
        <Link
          href="/dashboard/irl/obs"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Cloud OBS
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Stream keys</h1>
        <p className="text-muted-foreground text-sm">Send your IRL stream to StreamWizard.</p>
      </div>

      <Alert>
        <Smartphone />
        <AlertTitle>Streaming with the StreamWizard Live app?</AlertTitle>
        <AlertDescription>Just log in. No key or URL needed.</AlertDescription>
      </Alert>

      {!access.canInteract && <FeatureDisabledBanner />}

      <IngestLiveStats />

      <IngestKeysSection initialKeys={keys ?? []} ingestHost={ingestHost} canInteract={access.canInteract} />
    </div>
  );
}
