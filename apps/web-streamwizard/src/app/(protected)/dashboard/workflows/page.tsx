import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@repo/ui/components/ui/button";
import { listWorkflows } from "@repo/supabase/queries/workflows/manage";
import { listShareStates } from "@repo/supabase/queries/workflows/shared";
import { getPageAuthContext } from "@/lib/auth";
import { loadStepProducts, loadWorkflowLimits } from "@/lib/workflows/limits";
import { listReadyMade } from "@/lib/workflows/ready-made";
import { type ShareStatus, shareStatus } from "@/lib/workflows/share-status";
import { RefreshOnReturn } from "@/components/shared/refresh-on-return";
import { ReadyMadeDialog } from "@/components/workflows/library/ready-made-dialog";
import { RecipeList } from "@/components/workflows/list/recipe-list";
import { WorkflowList } from "@/components/workflows/list/workflow-list";
import { sharedSlugSchema } from "@/schemas/workflows";
import { botState } from "@/server/commands/load";
import { commandsByWorkflow } from "@/server/commands/names";
import { loadDiscordServers } from "@/server/workflows/discord-options";

export const metadata: Metadata = { title: "Workflows" };

type WorkflowsPageProps = { searchParams: Promise<{ library?: string | string[] }> };

/** Whether the Discord templates can be used. Doesn't ask Discord. */
async function loadBotState(userId: string) {
  const products = await loadStepProducts(userId);
  return botState(products, { servers: await loadDiscordServers(userId, products) });
}

export default async function WorkflowsPage({ searchParams }: WorkflowsPageProps) {
  const { library } = await searchParams;
  // `?library=<slug>` opens the library on that workflow, `?library` on the list.
  const libraryStartsOn = library === undefined ? null : (sharedSlugSchema.safeParse(library).data ?? "");
  const ctx = await getPageAuthContext();

  const [rows, limits, shares, bot, commands] = await Promise.all([
    listWorkflows(ctx.supabase, ctx.user.id),
    loadWorkflowLimits(ctx.user.id),
    listShareStates(ctx.supabase, ctx.user.id),
    loadBotState(ctx.user.id),
    commandsByWorkflow(ctx),
  ]);
  const workflows = rows.map((workflow) => ({ ...workflow, command: commands.get(workflow.id) ?? null }));
  const sharing: Record<string, ShareStatus | null> = Object.fromEntries([...shares].map(([id, state]) => [id, shareStatus(state)]));
  const count = workflows.filter(({ isReadyMade }) => !isReadyMade).length;
  const atLimit = count >= limits.max_workflows;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-8">
      {/* One may have changed or run while another tab was open. */}
      <RefreshOnReturn />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Workflows</h1>
          <p className="text-muted-foreground text-sm">
            Let StreamWizard react for you: thank a raider, celebrate a big cheer, answer a chat command.
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <ReadyMadeDialog libraryStartsOn={libraryStartsOn} workflows={listReadyMade()} bot={bot} atLimit={atLimit} />
          {atLimit ? (
            <Button className="h-11 grow md:h-9" disabled>
              <Plus aria-hidden />
              New workflow
            </Button>
          ) : (
            <Button asChild className="h-11 grow md:h-9">
              <Link href="/dashboard/workflows/new">
                <Plus aria-hidden />
                New workflow
              </Link>
            </Button>
          )}
        </div>
      </div>

      {workflows.length > 0 ? (
        <WorkflowList
          workflows={workflows}
          sharing={sharing}
          room={
            <p className="text-muted-foreground text-sm tabular-nums sm:ml-auto">
              {count} of {limits.max_workflows} used
              {count < workflows.length && ", without your ready-made commands"}
              {atLimit && ". Delete one to make room for a new one."}
            </p>
          }
        />
      ) : (
        <section className="space-y-3">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">Pick your first one</h2>
            <p className="text-muted-foreground text-sm">It opens so you can check it. Nothing happens on stream until you switch it on.</p>
          </div>
          <RecipeList bot={bot} />
        </section>
      )}
    </div>
  );
}
