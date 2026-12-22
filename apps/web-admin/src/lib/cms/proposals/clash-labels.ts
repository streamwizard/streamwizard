import type { Clash } from "@/lib/cms/editor/merge-drafts";
import { fieldLabel } from "@/lib/cms/revisions/compare-content";

/** A part that the agent and someone else both changed, in words. */
export function clashLabel(clash: Clash, guide: boolean): string {
  if (clash.kind === "field") return fieldLabel(clash.field, guide);
  if (clash.kind === "order") return "The order of the sections";
  const section = `Section "${clash.title.trim() || "Untitled"}"`;
  if (clash.how === "removed by me") return `${section}, which was removed since`;
  return clash.how === "removed by them" ? `${section}, which the agent takes out` : section;
}
