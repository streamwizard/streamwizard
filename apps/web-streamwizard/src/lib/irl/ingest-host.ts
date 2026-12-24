import "server-only";
import { createAdminClient } from "@repo/supabase/next/admin";
import { getActiveIngestNodeHosts } from "@repo/supabase/queries/ingest/nodes";
import { env } from "@/lib/env";

/**
 * The host encoders push to: the domain of the linked ingest node, else its
 * public IP, else NEXT_PUBLIC_INGEST_HOST. Null when no server is set up; say
 * that, instead of showing an address that leads nowhere.
 */
export async function getIngestHost(): Promise<string | null> {
  const hosts = await getActiveIngestNodeHosts(createAdminClient());
  return hosts?.public_hostname ?? hosts?.public_ip ?? env.NEXT_PUBLIC_INGEST_HOST ?? null;
}
