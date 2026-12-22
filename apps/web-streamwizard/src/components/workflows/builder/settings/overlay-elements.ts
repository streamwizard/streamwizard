import { type OverlayElement, WORKFLOW_PLAYER_ITEM_TYPE } from "@repo/supabase/queries/overlays/workflow-players";
import type { FieldInput } from "@repo/workflows/catalog/types";

/** The fields that pick an element of an overlay, and which ones each of them offers. */
export type OverlayElementInput = Extract<FieldInput, "overlay_player" | "overlay_element" | "overlay_text" | "overlay_timer">;

const TYPE: Partial<Record<OverlayElementInput, string>> = {
  overlay_player: WORKFLOW_PLAYER_ITEM_TYPE,
  overlay_text: "text_widget",
  overlay_timer: "timer_widget",
};

export function elementsFor(input: OverlayElementInput, elements: readonly OverlayElement[]): OverlayElement[] {
  const type = TYPE[input];
  // A Workflow player shows itself only when it plays something, so there is nothing to show or hide.
  return elements.filter((element) => (type ? element.type === type : element.type !== WORKFLOW_PLAYER_ITEM_TYPE));
}

/** Why a step with this pick will be skipped, or null when it's fine. `picked` is undefined when the element is gone. */
export function elementNotice(input: OverlayElementInput, picked: OverlayElement | undefined): string | null {
  if (!picked) return "The one you picked isn't in your overlays any more. Pick another one.";
  if (input === "overlay_player" && !picked.isVisible) return "This player is hidden in your overlay, so this step is skipped. Make it visible again.";
  if (input === "overlay_timer" && !picked.startedByWorkflow) {
    return "This timer counts by itself, so this step is skipped. Set it to be started by a workflow.";
  }
  return null;
}

export const EMPTY_TEXT: Record<OverlayElementInput, string> = {
  overlay_player: "You don't have a Workflow player yet. It's the spot in your overlay where this plays.",
  overlay_element: "Your overlays are still empty. Add something to one first.",
  overlay_text: "Add a Text to one of your overlays first.",
  overlay_timer: "Add a Timer to one of your overlays first.",
};
