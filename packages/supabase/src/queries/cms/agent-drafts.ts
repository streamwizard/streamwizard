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

/** A proposed change, next to the post. `contentVersion` is the version of the text in `base`. */
export const proposeCmsChange = withMetrics(
  "cms_proposals",
  "insert",
  async (
    client: DBClient,
    input: { keyId: string; contentId: string; contentVersion: number; base: object; proposed: object; note: string | null },
  ) =>
    client.rpc("cms_agent_propose", {
      p_key_id: input.keyId,
      p_content_id: input.contentId,
      p_base_version: input.contentVersion,
      p_base: input.base as Json,
      p_proposed: input.proposed as Json,
      p_note: input.note as string,
    }),
);
