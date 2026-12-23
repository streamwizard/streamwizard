import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listWorkflows } from "@repo/supabase/queries/workflows/manage";
import { listRunsForSupport } from "@repo/supabase/queries/workflows/support";
import { Badge } from "@repo/ui/components/ui/badge";
import { Card, CardContent } from "@repo/ui/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@repo/ui/components/ui/empty";
import { getStep } from "@repo/workflows/catalog/registry";
import type { Metadata } from "next";
import { PageTabs } from "@/components/shared/page/page-tabs";
import { SectionHeading } from "@/components/shared/page/section-heading";
import { When } from "@/components/users/detail";
import { SupportRunList } from "@/components/users/workflows/support-run-list";
import { loadAdminUser } from "@/lib/users/users";

export const metadata: Metadata = { title: "Workflows" };
export const dynamic = "force-dynamic";

const RUN_LIMIT = 50;

export default async function UserWorkflowsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ runs?: string }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const user = await loadAdminUser(id);
  const failedOnly = query.runs !== "all";
  const [workflows, runs] = await Promise.all([
    listWorkflows(supabaseAdmin, user.id),
    listRunsForSupport(supabaseAdmin, user.id, { failedOnly, limit: RUN_LIMIT }),
  ]);
  const base = `/users/${user.id}/workflows`;

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <SectionHeading>Workflows ({workflows.length})</SectionHeading>
        {workflows.length === 0 ? (
          <p className="text-sm text-muted-foreground">They haven&apos;t made a workflow yet.</p>
        ) : (
          <Card className="py-0">
            <CardContent className="divide-y px-4 py-1">
              {workflows.map((workflow) => (
                <div key={workflow.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                  <span className="min-w-0 flex-1 truncate font-medium">{workflow.name}</span>
                  <span className="text-muted-foreground">{workflow.triggerType ? (getStep(workflow.triggerType)?.label ?? workflow.triggerType) : "No trigger"}</span>
                  <Badge variant={workflow.enabled ? "default" : "outline"}>{workflow.enabled ? "On" : "Off"}</Badge>
                  <span className="text-xs text-muted-foreground">
                    edited <When iso={workflow.updatedAt} />
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <SectionHeading>Runs</SectionHeading>
          <PageTabs
            label="Which runs"
            variant="pills"
            tabs={[
              { href: base, label: "Failed", active: failedOnly },
              { href: `${base}?runs=all`, label: "All", active: !failedOnly },
            ]}
          />
          <p className="text-sm text-muted-foreground">Newest {RUN_LIMIT}, kept for the plan&apos;s history window.</p>
        </div>
        {runs.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>{failedOnly ? "No failed runs" : "No runs"}</EmptyTitle>
              <EmptyDescription>{failedOnly ? "Nothing failed in the runs still on file." : "None of their workflows has run yet, or the runs have expired."}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <SupportRunList runs={runs} />
        )}
      </section>
    </div>
  );
}
