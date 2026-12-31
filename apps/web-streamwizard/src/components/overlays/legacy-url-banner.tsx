import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { reportError } from "@repo/sentry";
import { createClient } from "@repo/supabase/next/server";
import { getOverlaySceneSlugs } from "@repo/supabase/queries/overlays/overlays";
import { LEGACY_SLUG_CUTOFF, isLegacySlug, isRetiredSlug } from "@repo/supabase/overlay-slug";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/ui/alert";

interface LegacyOverlayUrlBannerProps {
  userId: string;
}

const CUTOFF_LABEL = LEGACY_SLUG_CUTOFF.toLocaleDateString("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

// Tells streamers whose overlays still have an old, short URL to swap them
// before the cutoff, and that they stopped working after it. Rendered inside
// Suspense, so the dashboard never waits on this read.
export async function LegacyOverlayUrlBanner({ userId }: LegacyOverlayUrlBannerProps) {
  const supabase = await createClient();
  const { data, error } = await getOverlaySceneSlugs(supabase, userId);
  if (error) {
    reportError(error, "legacy-overlay-url-banner.read", { userId });
    return null;
  }

  const legacy = (data ?? []).filter((scene) => isLegacySlug(scene.slug));
  const count = legacy.length;
  if (count === 0) return null;

  const overlays = count === 1 ? "1 overlay" : `${count} overlays`;
  const retired = legacy.some((scene) => isRetiredSlug(scene.slug));

  return (
    <Alert className="mb-4 border-amber-500/40">
      <ShieldAlert className="h-4 w-4 text-amber-500" aria-hidden />
      <AlertTitle>
        {retired ? `${overlays} stopped loading in OBS` : `${overlays} still ${count === 1 ? "uses" : "use"} an old URL`}
      </AlertTitle>
      <AlertDescription>
        <p>
          {retired
            ? `Old, short overlay URLs stopped working on ${CUTOFF_LABEL}. `
            : `Old, short overlay URLs are easier to guess, so they stop working on ${CUTOFF_LABEL}. `}
          Open{" "}
          <Link href="/dashboard/overlays" className="font-medium underline underline-offset-4">
            Overlays
          </Link>
          , pick &ldquo;Old URL format. Upgrade it&rdquo; on each one, then paste the new URL into OBS.
        </p>
      </AlertDescription>
    </Alert>
  );
}
