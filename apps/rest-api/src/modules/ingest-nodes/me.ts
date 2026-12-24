import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { type IngestNodeSelfReport, updateIngestNodeSelfReport } from "@repo/supabase/queries/ingest/nodes";

// Called by ingest-server's install script once it actually has a Tailscale
// IP -- in the deferred-join case that's only true after /claim already
// returned (the auth key needed to join comes back IN that response), so it
// can't be included in the original claim body and needs its own round trip.
// The ingest itself calls it at each start, with its version only.
export async function updateIngestNodeMe(nodeId: string, selfReport: IngestNodeSelfReport) {
  try {
    return { ok: true as const, node: await updateIngestNodeSelfReport(supabase, nodeId, selfReport) };
  } catch (err) {
    reportError(err, "ingest-nodes.me.update", { nodeId });
    return { ok: false as const };
  }
}
