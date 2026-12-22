/** One workflow with a step that uses one overlay element. */
export type WorkflowUse = { itemId: string; workflowName: string };

/** The names of the workflows that use any of these elements, each once. */
export function workflowsUsing(uses: readonly WorkflowUse[], itemIds: ReadonlySet<string>): string[] {
  return [...new Set(uses.filter((use) => itemIds.has(use.itemId)).map((use) => use.workflowName))];
}

/** '"Raid hype"', '"Raid hype" and "Lurk"', '"Raid hype", "Lurk" and 2 more'. */
export function quoteNames(names: readonly string[]): string {
  const quoted = names.map((name) => `"${name}"`);
  if (quoted.length <= 2) return quoted.join(" and ");
  return quoted.length === 3 ? `${quoted[0]}, ${quoted[1]} and ${quoted[2]}` : `${quoted[0]}, ${quoted[1]} and ${quoted.length - 2} more`;
}
