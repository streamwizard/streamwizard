import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import type { ValidationIssue } from "@repo/workflows/definition/validate";

/** What to fix in a step, and the setting it is about. */
export type StepIssue = { message: string; field?: string };

/**
 * The problems per step, for its card and its panel. Those already show which
 * step it is, so its name in front ("\"Wait\": Fill in …") goes.
 */
export function stepIssues(issues: readonly ValidationIssue[]): Map<string, StepIssue[]> {
  const byStep = new Map<string, StepIssue[]>();
  for (const { nodeId, message, field } of issues) {
    if (!nodeId) continue;
    const issue = { message: message.replace(/^"[^"]*": /, ""), ...(field ? { field } : {}) };
    byStep.set(nodeId, [...(byStep.get(nodeId) ?? []), issue]);
  }
  return byStep;
}

/** What the last save said about each step, and the version that was sent. */
export type SavedIssues = { issues: readonly ValidationIssue[]; definition: WorkflowDefinition };

/**
 * The problems the builder finds itself, plus those only the server can see (a
 * channel that isn't there any more, a slash command that is taken). One of the
 * server's counts until that step's settings change; the next save looks again.
 */
export function withSavedIssues(own: readonly ValidationIssue[], saved: SavedIssues | null, current: WorkflowDefinition): ValidationIssue[] {
  if (!saved) return [...own];
  const configIn = (definition: WorkflowDefinition, nodeId: string | undefined) => definition.nodes.find((node) => node.id === nodeId)?.config;
  const found = (issue: ValidationIssue) => own.some((other) => other.nodeId === issue.nodeId && other.message === issue.message);
  const stillCounts = (issue: ValidationIssue) => {
    const config = configIn(current, issue.nodeId);
    return config !== undefined && config === configIn(saved.definition, issue.nodeId) && !found(issue);
  };
  return [...own, ...saved.issues.filter(stillCounts)];
}
