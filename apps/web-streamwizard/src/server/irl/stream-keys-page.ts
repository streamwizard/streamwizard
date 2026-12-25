import "server-only";
import { createAdminClient } from "@repo/supabase/next/admin";
import { type IngestStreamKey, selectIngestKeys } from "@repo/supabase/queries/ingest/ingest";
import { getSrtPassphrasesForUser } from "@repo/supabase/queries/ingest/srt-passphrase";
import { listRecentIngestSessions, type RecentIngestSession } from "@repo/supabase/queries/ingest/user-sessions";
import { getIngestHost } from "@/lib/irl/ingest-host";
import { orNull } from "@/lib/or-null";

const RECENT_STREAMS = 5;

interface StreamKeysPageData {
  keys: IngestStreamKey[];
  /** By key id, only the keys that have one. Null when they couldn't be read: that is not "off". */
  passphrases: Record<string, string> | null;
  /** Null when they couldn't be read. */
  recentStreams: RecentIngestSession[] | null;
  /** Null when no stream server is set up. */
  ingestHost: string | null;
  /** When this was read, to tell a running stream from one that never closed. */
  now: number;
}

/**
 * What the stream keys page shows of `userId`'s own keys. The page is about
 * the keys and the server, so it throws when one of those can't be read.
 */
export async function loadStreamKeysPage(userId: string): Promise<StreamKeysPageData> {
  const client = createAdminClient();
  const [keys, passphrases, recentStreams, ingestHost] = await Promise.all([
    selectIngestKeys(client, userId),
    orNull(getSrtPassphrasesForUser(client, userId), "stream-keys.passphrases", { userId }),
    orNull(listRecentIngestSessions(client, userId, RECENT_STREAMS), "stream-keys.recent-streams", { userId }),
    getIngestHost(),
  ]);
  if (keys.error) throw keys.error;
  return {
    keys: keys.data,
    passphrases: passphrases && Object.fromEntries(passphrases),
    recentStreams,
    ingestHost,
    now: Date.now(),
  };
}
