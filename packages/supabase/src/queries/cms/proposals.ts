import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/**
 * Changes an admin's AI agent proposed (agent-drafts.ts stores them), and what
 * an admin decides about one. Service-role client only.
 */

type DBClient = SupabaseClient<Database>;

/** What tells proposals apart, without their text. */
const SUMMARY = "id, content_id, agent_name, created_by, note, created_at";

/** The proposals of a post that wait for an answer, oldest first. */
export const listOpenCmsProposals = withMetrics("cms_proposals", "select", async (client: DBClient, contentId: string) =>
  client.from("cms_proposals").select(SUMMARY).eq("content_id", contentId).eq("status", "open").order("created_at"),
);

/** The newest open proposals of every post that isn't in the trash. */
export const listAllOpenCmsProposals = withMetrics("cms_proposals", "select", async (client: DBClient, limit: number) =>
  client
    .from("cms_proposals")
    .select(`${SUMMARY}, content:cms_content!inner(title)`)
    .eq("status", "open")
    .is("content.deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(limit),
);

/** One proposal with its text, while nobody has decided on it. */
export const getOpenCmsProposal = withMetrics("cms_proposals", "select", async (client: DBClient, id: string) =>
  client
    .from("cms_proposals")
    .select("id, content_id, base_version, base, proposed")
    .eq("id", id)
    .eq("status", "open")
    .maybeSingle(),
);

/** Puts a proposal in the draft. `fields` and `sections` are the draft with it in. */
export const takeCmsProposal = withMetrics(
  "cms_content",
  "update",
  async (
    client: DBClient,
    input: { id: string; actorId: string; lockVersion: number; fields: Record<string, unknown>; sections: unknown[] | null },
  ) =>
    client.rpc("cms_take_proposal", {
      p_proposal_id: input.id,
      p_actor: input.actorId,
      p_expected_lock_version: input.lockVersion,
      p_fields: input.fields as Json,
      p_sections: input.sections as Json,
    }),
);

/** Says no to a proposal. Finds nothing when someone decided already. */
export const dismissCmsProposal = withMetrics("cms_proposals", "update", async (client: DBClient, id: string, actorId: string) =>
  client
    .from("cms_proposals")
    .update({ status: "dismissed", decided_by: actorId, decided_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "open")
    .select("content_id")
    .maybeSingle(),
);
