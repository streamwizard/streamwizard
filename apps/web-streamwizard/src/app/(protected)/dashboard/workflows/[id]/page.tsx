import { guidSchema } from "@repo/schemas/ids";
import { listObsOverlayNames } from "@repo/supabase/queries/overlays/overlays";
import { listOverlayElements } from "@repo/supabase/queries/overlays/workflow-players";
import { getTwitchLinkByUserId } from "@repo/supabase/queries/users/user";
import { getWorkflowForEdit, listWorkflowRuns } from "@repo/supabase/queries/workflows/manage";
import { describeError } from "@repo/sentry/safe-error";
import { TwitchApi } from "@repo/twitch-api";
import { readDefinition } from "@repo/workflows/definition/migrate";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { WorkflowBuilder } from "@/components/workflows/builder/workflow-builder";
import { RunHistory } from "@/components/workflows/history/run-history";
import { getPageAuthContext } from "@/lib/auth";
import { toRunHistory } from "@/lib/workflows/history";
import { loadStepProducts, loadWorkflowLimits } from "@/lib/workflows/limits";
import { loadCommandUsage } from "@/server/workflows/discord-commands";
import { loadDiscordOptions } from "@/server/workflows/discord-options";

export const metadata: Metadata = { title: "Edit workflow" };

const REWARDS_SCOPE = "channel:read:redemptions";
const EMPTY_DEFINITION = { schemaVersion: 1 as const, nodes: [], edges: [] };

/**
 * The channel's rewards for the reward picker, each marked when StreamWizard
 * made it (the only ones workflows may change). Null when the token can't
 * read them or Twitch says no.
 */
async function loadRewards(broadcasterId: string, scopes: string[] | null) {
  if (scopes !== null && !scopes.includes(REWARDS_SCOPE)) return null;
  try {
    const channels = new TwitchApi(broadcasterId).channels;
    const [rewards, ours] = await Promise.all([channels.getCustomRewards(), channels.getCustomRewards({ onlyOurs: true })]);
    const ourIds = new Set(ours.map((reward) => reward.id));
    return rewards.map((reward) => ({ id: reward.id, title: reward.title, ours: ourIds.has(reward.id) }));
  } catch (error) {
    console.warn(`[workflows] reward list failed: ${describeError(error)}`);
    return null;
  }
}

export default async function EditWorkflowPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await getPageAuthContext();
  const id = guidSchema.safeParse((await params).id);
  if (!id.success) notFound();

  const [workflow, limits, products, link, elements, overlays, runs] = await Promise.all([
    getWorkflowForEdit(ctx.supabase, ctx.user.id, id.data),
    loadWorkflowLimits(ctx.user.id),
    loadStepProducts(ctx.user.id),
    getTwitchLinkByUserId(ctx.supabase, ctx.user.id),
    listOverlayElements(ctx.supabase, ctx.user.id),
    listObsOverlayNames(ctx.supabase, ctx.user.id),
    listWorkflowRuns(ctx.supabase, ctx.user.id, id.data, 50),
  ]);
  if (!workflow) notFound();
  const scopes = link?.twitch_scopes ?? null;
  const [rewards, discord, commands] = await Promise.all([
    loadRewards(ctx.broadcasterId, scopes),
    loadDiscordOptions(ctx.user.id, products),
    loadCommandUsage(ctx, workflow.id, products),
  ]);

  const plan = { allowedStepTypes: limits.allowed_step_types, products };

  return (
    <WorkflowBuilder
      workflowId={workflow.id}
      name={workflow.name}
      definition={workflow.definition ? readDefinition(workflow.definition) : EMPTY_DEFINITION}
      enabled={workflow.enabled}
      version={workflow.version}
      grantedScopes={scopes}
      limits={{ maxSteps: limits.max_steps_per_workflow, ...plan }}
      options={{ elements, overlays, rewards, plan, discord, commands }}
      history={<RunHistory runs={toRunHistory(runs)} retentionDays={limits.history_retention_days} />}
    />
  );
}
