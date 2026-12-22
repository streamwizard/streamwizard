import type { Metadata } from "next";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listAdminIds } from "@repo/supabase/queries/auth/roles";
import { listCmsAgentKeys } from "@repo/supabase/queries/cms/agent-keys";
import { listAllOpenCmsProposals } from "@repo/supabase/queries/cms/proposals";
import { AgentKeysView } from "@/components/content/agent-keys/agent-keys-view";
import { toAgentKeyRow } from "@/lib/cms/agent-keys";
import { loadCmsPeople } from "@/lib/cms/people";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "AI agents" };

export default async function AgentsPage() {
  const [{ data, error }, adminIds, proposals] = await Promise.all([
    listCmsAgentKeys(supabaseAdmin),
    listAdminIds(supabaseAdmin),
    listAllOpenCmsProposals(supabaseAdmin, 50),
  ]);
  if (error) throw error;
  if (proposals.error) throw proposals.error;
  const personOf = await loadCmsPeople([
    ...data.map((key) => key.user_id),
    ...proposals.data.map((proposal) => proposal.created_by),
  ]);
  return (
    <AgentKeysView
      proposals={proposals.data.map((proposal) => ({
        id: proposal.id,
        contentId: proposal.content_id,
        title: proposal.content.title.trim() || "Untitled",
        agent: proposal.agent_name,
        owner: personOf(proposal.created_by),
        createdAt: proposal.created_at,
      }))}
      keys={data.map((key) =>
        toAgentKeyRow(key, {
          owner: personOf(key.user_id)?.name ?? null,
          ownerIsAdmin: adminIds.includes(key.user_id),
        }),
      )}
    />
  );
}
