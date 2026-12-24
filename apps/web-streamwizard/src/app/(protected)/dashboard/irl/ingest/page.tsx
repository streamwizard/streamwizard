import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Smartphone } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui";
import { IngestLiveStats } from "@/components/irl/ingest-live-stats";
import { StreamKeysSection } from "@/components/irl/stream-keys/stream-keys-section";
import { RecentStreams } from "@/components/irl/stream-keys/recent-streams";
import { FeatureDisabledBanner } from "@/components/shared/feature-disabled-banner";
import { requireProductAccess } from "@/lib/require-product-access";
import { getSessionUser } from "@/lib/session";
import { loadStreamKeysPage } from "@/server/irl/stream-keys-page";

export const metadata: Metadata = { title: "Stream keys" };

export default async function StreamKeysPage() {
  const access = await requireProductAccess("cloud_obs");
  const user = await getSessionUser();
  const { keys, passphrases, recentStreams, ingestHost, now } = await loadStreamKeysPage(user.id);

  return (
    <div className="w-full max-w-[100rem] space-y-8">
      <div className="space-y-1">
        <Link
          href="/dashboard/irl/obs"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          Cloud OBS
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Stream keys</h1>
        <p className="text-muted-foreground text-sm">Send your IRL stream from another app to StreamWizard.</p>
      </div>

      <Alert role="note" className="max-w-2xl">
        <Smartphone aria-hidden />
        <AlertTitle className="line-clamp-none">Streaming with the StreamWizard Live app?</AlertTitle>
        <AlertDescription>Just sign in. No key or URL needed.</AlertDescription>
      </Alert>

      {!access.canInteract && <FeatureDisabledBanner />}

      <StreamKeysSection
        initialKeys={keys}
        initialPassphrases={passphrases}
        ingestHost={ingestHost}
        canInteract={access.canInteract}
        liveStats={<IngestLiveStats />}
        recentStreams={
          <RecentStreams
            sessions={recentStreams}
            keyLabels={Object.fromEntries(keys.map((key) => [key.id, key.label]))}
            now={now}
          />
        }
      />
    </div>
  );
}
