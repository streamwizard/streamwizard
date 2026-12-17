import { getWorkflowRevision } from "@repo/supabase/queries/workflows/revisions";
import { type ActiveWorkflowTrigger, listActiveTriggers } from "@repo/supabase/queries/workflows/triggers";
import { getWorkflowRunInfo, type WorkflowRunInfo } from "@repo/supabase/queries/workflows/workflows";
import { TtlCache } from "@repo/ttl-cache";
import type { DBClient } from "@/types/db";
import { readDefinition } from "@repo/workflows/definition/migrate";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";

/**
 * Cached reads of what the engine runs. Revisions never change, so they stay
 * warm for an hour. Workflow on/off state and trigger lists change on save;
 * 30 seconds bounds how long an edit takes to apply.
 */
// TODO(SW-555): clear the trigger and workflow caches on save (ws-server push) instead of waiting out the TTL.
export function createDefinitionCache(client: DBClient) {
  const revisions = new TtlCache<WorkflowDefinition>({ ttlMs: 60 * 60_000, negativeTtlMs: 30_000, maxEntries: 2000 });
  const workflows = new TtlCache<WorkflowRunInfo>({ ttlMs: 30_000, maxEntries: 5000 });
  const triggers = new TtlCache<ActiveWorkflowTrigger[]>({ ttlMs: 30_000, maxEntries: 5000 });

  return {
    definition(workflowId: string, version: number): Promise<WorkflowDefinition | null> {
      return revisions.fetch(`${workflowId}:${version}`, async () => {
        const row = await getWorkflowRevision(client, workflowId, version);
        return row ? readDefinition(row.definition) : null;
      });
    },
    workflow(workflowId: string): Promise<WorkflowRunInfo | null> {
      return workflows.fetch(workflowId, () => getWorkflowRunInfo(client, workflowId));
    },
    async triggers(userId: string, eventType: string): Promise<ActiveWorkflowTrigger[]> {
      return (await triggers.fetch(`${userId}:${eventType}`, () => listActiveTriggers(client, userId, eventType))) ?? [];
    },
  };
}

export type DefinitionCache = ReturnType<typeof createDefinitionCache>;
