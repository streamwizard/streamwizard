import type { Metadata } from "next";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listAdminIds } from "@repo/supabase/queries/auth/roles";
import { listCmsAgentKeys } from "@repo/supabase/queries/cms/agent-keys";
import { AgentKeysView } from "@/components/content/agent-keys/agent-keys-view";
import { toAgentKeyRow } from "@/lib/cms/agent-keys";
import { loadCmsPeople } from "@/lib/cms/people";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "AI agents" };

export default async function AgentsPage() {
  const [{ data, error }, adminIds] = await Promise.all([listCmsAgentKeys(supabaseAdmin), listAdminIds(supabaseAdmin)]);
  if (error) throw error;
  const personOf = await loadCmsPeople(data.map((key) => key.user_id));
  return (
    <AgentKeysView
      keys={data.map((key) =>
        toAgentKeyRow(key, {
          owner: personOf(key.user_id)?.name ?? null,
          ownerIsAdmin: adminIds.includes(key.user_id),
        }),
      )}
    />
  );
}
