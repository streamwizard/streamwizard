import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";
import type { CmsContentType } from "./content";

/**
 * What an admin's AI agent writes. The database functions behind these check
 * the key again, count the write, and run as a role that can't publish,
 * change or delete a post. Service-role client only.
 */

type DBClient = SupabaseClient<Database>;

/** A new draft that waits for a read, with its first version. Returns its id. */
export const createCmsAgentDraft = withMetrics(
  "cms_content",
  "insert",
  async (
    client: DBClient,
    input: { keyId: string; type: CmsContentType; fields: Record<string, unknown>; sections: unknown[] },
  ) =>
    client.rpc("cms_agent_create_draft", {
      p_key_id: input.keyId,
      p_type: input.type,
      p_fields: input.fields as Json,
      p_sections: input.sections as Json,
    }),
);
