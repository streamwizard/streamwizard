import { type WorkflowDefinition, WorkflowDefinitionSchema } from "./schema";

/**
 * Reads a stored definition (a jsonb column) into the current shape. Old
 * `schemaVersion`s are upgraded here, one step per version, so readers only
 * ever see the latest. Version 1 is the only one so far. Throws (ZodError)
 * when the stored value doesn't parse.
 */
export function readDefinition(raw: unknown): WorkflowDefinition {
  return WorkflowDefinitionSchema.parse(raw);
}
