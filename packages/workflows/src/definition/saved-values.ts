import type { WorkflowDefinition, WorkflowNode } from "./schema";

/**
 * The saved values a workflow can offer: the ones the streamer has, plus the
 * channel values its own steps make on their first run, with the kind of each
 * so checks can compare numbers ("Deaths is more than 10").
 */

export type ValueKind = "number" | "string" | "boolean";

/** The streamer's own values, loaded by the builder page (catalog/state.ts). */
export type KnownValues = {
  channel: readonly { key: string; type: ValueKind }[];
  viewer: readonly { key: string; label: string; type: ValueKind }[];
};

const keyOf = (node: WorkflowNode): string | null => (typeof node.config?.key === "string" && node.config.key !== "" ? node.config.key : null);

/** What an Update step makes of a value that isn't there yet. */
export function madeKind(node: WorkflowNode): ValueKind {
  const { action, value } = node.config ?? {};
  if (action === "yes" || action === "no" || action === "flip") return "boolean";
  if (action !== "set") return "number";
  return typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? "number" : "string";
}

/** Channel values the streamer has or this workflow makes, by key. */
export function channelValuesIn(def: WorkflowDefinition, values?: KnownValues): { key: string; type: ValueKind }[] {
  const byKey = new Map((values?.channel ?? []).map((value) => [value.key, value.type]));
  for (const node of def.nodes) {
    const key = node.type === "state.channel_update" ? keyOf(node) : null;
    if (key && !byKey.has(key)) byKey.set(key, madeKind(node));
  }
  return [...byKey].map(([key, type]) => ({ key, type })).sort((a, b) => a.key.localeCompare(b.key));
}

/** The kind of the `value` a saved-value step gives, or null when it isn't one or the value is unknown. */
export function savedValueKind(node: WorkflowNode, def: WorkflowDefinition, values?: KnownValues): ValueKind | null {
  const key = keyOf(node);
  if (!key) return null;
  if (node.type === "state.channel_update" || node.type === "state.channel_get") {
    return channelValuesIn(def, values).find((value) => value.key === key)?.type ?? null;
  }
  if (node.type === "state.viewer_update" || node.type === "state.viewer_get") {
    return values?.viewer.find((value) => value.key === key)?.type ?? null;
  }
  return null;
}

/** The kind of the value an Update step works on, or null when only the step itself says what it is. */
export function updateKind(node: WorkflowNode, def: WorkflowDefinition, values?: KnownValues): ValueKind | null {
  return savedValueKind(node, { ...def, nodes: def.nodes.filter((other) => other.id !== node.id) }, values);
}
