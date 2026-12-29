import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@repo/ui/components/ui/button";
import { listWorkflows } from "@repo/supabase/queries/workflows/manage";
import { listShareStates } from "@repo/supabase/queries/workflows/shared";
import { getPageAuthContext } from "@/lib/auth";
import { loadStepProducts, loadWorkflowLimits } from "@/lib/workflows/limits";
import { type ShareStatus, shareStatus } from "@/lib/workflows/share-status";
import { LibraryDialog } from "@/components/workflows/library/library-dialog";
import { RecipeList } from "@/components/workflows/list/recipe-list";
import { WorkflowList } from "@/components/workflows/list/workflow-list";
import { cn } from "@/lib/utils";
import { sharedSlugSchema } from "@/schemas/workflows";
import { botState } from "@/server/commands/load";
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

  const [workflows, limits, shares, bot] = await Promise.all([
    listWorkflows(ctx.supabase, ctx.user.id),
    loadWorkflowLimits(ctx.user.id),
    listShareStates(ctx.supabase, ctx.user.id),
    loadBotState(ctx.user.id),
  ]);
  const sharing: Record<string, ShareStatus | null> = Object.fromEntries([...shares].map(([id, state]) => [id, shareStatus(state)]));
  const count = workflows.filter(({ isReadyMade }) => !isReadyMade).length;
  const atLimit = count >= limits.max_workflows;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Workflows</h1>
          <p className="text-muted-foreground text-sm">
            Let StreamWizard react for you: thank a raider, celebrate a big cheer, answer a chat command.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="h-11 md:h-9">
            <Link href="/dashboard/workflows/values">Saved values</Link>
          </Button>
          <LibraryDialog startsOn={libraryStartsOn} atLimit={atLimit} />
          {atLimit ? (
            <Button className="h-11 md:h-9" disabled>
              <Plus aria-hidden />
              New workflow
            </Button>
          ) : (
            <Button asChild className="h-11 md:h-9">
              <Link href="/dashboard/workflows/new">
                <Plus aria-hidden />
                New workflow
              </Link>
            </Button>
          )}
        </div>
      </div>

      {workflows.length > 0 ? (
        <div className={cn("grid grid-cols-1 items-start gap-8", !atLimit && "xl:grid-cols-[minmax(0,1fr)_22rem]")}>
          <section className="space-y-3">
            <div className="flex items-baseline justify-between gap-4">
              <h2 className="text-lg font-semibold">Your workflows</h2>
              <span className="text-muted-foreground text-sm tabular-nums">
                {count} of {limits.max_workflows} used
                {count < workflows.length && ", without your ready-made commands"}
              </span>
            </div>
            {atLimit && (
              <p className="text-muted-foreground text-sm">Delete one to make room for a new one.</p>
            )}
            <WorkflowList workflows={workflows} sharing={sharing} />
          </section>
          {!atLimit && (
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Add a ready-made one</h2>
              <RecipeList look="row" bot={bot} />
            </section>
          )}
        </div>
      ) : (
        <section className="space-y-3">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">Pick your first one</h2>
            <p className="text-muted-foreground text-sm">It opens so you can check it. Nothing happens on stream until you switch it on.</p>
          </div>
          <RecipeList look="card" bot={bot} />
        </section>
      )}
    </div>
  );
}
