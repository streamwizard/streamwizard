import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

export type WorkflowRevision = Database["public"]["Tables"]["workflow_revisions"]["Row"];

/**
 * One saved version's definition. Revisions never change, so callers may cache
 * the result for as long as they like. The definition is raw jsonb: parse it
 * with `readDefinition` from `@repo/workflows/definition/migrate`.
 */
export async function getWorkflowRevision(
  client: DBClient,
  workflowId: string,
  version: number,
): Promise<Pick<WorkflowRevision, "definition" | "schema_version"> | null> {
  const { data, error } = await client
    .from("workflow_revisions")
    .select("definition, schema_version")
    .eq("workflow_id", workflowId)
    .eq("version", version)
    .maybeSingle();
  if (error) throw new Error(`Couldn't load workflow version: ${error.message}`);
  return data;
}
