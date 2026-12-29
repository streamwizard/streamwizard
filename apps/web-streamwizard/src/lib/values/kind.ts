import type { ViewerValueType } from "@repo/supabase/queries/users/viewer-states";
import type { ValueKind } from "@repo/workflows/definition/saved-values";

/** A channel value's kind, from what it holds now. A list a widget saved reads as text ("a, b") in a workflow. */
export function valueKind(value: unknown): ValueKind {
  return typeof value === "number" || typeof value === "boolean" ? (typeof value as "number" | "boolean") : "string";
}

/** A viewer value's kind, from what the streamer picked when making it. */
export function viewerKind(type: ViewerValueType): ValueKind {
  return type === "text" ? "string" : type;
}
