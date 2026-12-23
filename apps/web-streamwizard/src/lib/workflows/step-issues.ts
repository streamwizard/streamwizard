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
