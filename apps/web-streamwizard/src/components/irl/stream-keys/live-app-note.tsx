import { Smartphone } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui";
import type { IngestStreamKey } from "@repo/supabase/queries/ingest/ingest";

/**
 * What someone with our own app needs from this page: a stream key on the
 * account, and nothing to copy. With only turned-off keys the app can't stream
 * either, so then the page says just that.
 */
export function LiveAppNote({ keys }: { keys: Pick<IngestStreamKey, "is_active">[] }) {
  if (keys.length > 0 && !keys.some((key) => key.is_active)) return null;
  return (
    <Alert role="note" className="max-w-2xl">
      <Smartphone aria-hidden />
      <AlertTitle className="line-clamp-none">Streaming with the StreamWizard Live app?</AlertTitle>
      <AlertDescription>
        {keys.length > 0 ? "Just sign in." : "Create a stream key below first, then just sign in."} The app finds your
        key by itself, so there&apos;s nothing to copy.
      </AlertDescription>
    </Alert>
  );
}
