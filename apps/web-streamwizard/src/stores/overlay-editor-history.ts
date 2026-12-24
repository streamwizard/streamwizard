import type { OverlayItem, OverlayItemGroup } from "@repo/ui/components/overlay/types/item";
import { changedConfigPaths } from "@/lib/overlays/changed-config-paths";
import type { EditorScene } from "@/lib/overlays/scene-version";

/** What an undo step of the overlay editor holds, and which edits make one step together. */

/**
 * One undo step. The scene's size rides along with the items because changing
 * the resolution can reposition everything, and undoing half of that would
 * leave a layout built for a canvas that is no longer there.
 */
export interface EditorSnapshot {
  items: OverlayItem[];
  /** Groups change together with items (group, ungroup, delete), so they undo together. */
  groups: OverlayItemGroup[];
  width: number;
  height: number;
}

export interface EditorHistory {
  past: EditorSnapshot[];
  future: EditorSnapshot[];
}

const HISTORY_LIMIT = 50;
const CONFIG_HISTORY_COALESCE_MS = 400;

/** One shared empty list, so a scene without groups never looks changed. */
const NO_GROUPS: OverlayItemGroup[] = [];

export function sceneGroups(scene: EditorScene): OverlayItemGroup[] {
  return scene.groups ?? NO_GROUPS;
}

export function snapshotOf(scene: EditorScene): EditorSnapshot {
  return { items: scene.items, groups: sceneGroups(scene), width: scene.width, height: scene.height };
}

/**
 * Whether two snapshots are the same state. An edit makes new lists and undo
 * puts the old ones back, so comparing the lists themselves is enough, and
 * cheap enough for every mouse move of a drag.
 */
export function sameSnapshot(a: EditorSnapshot, b: EditorSnapshot): boolean {
  return a.items === b.items && a.groups === b.groups && a.width === b.width && a.height === b.height;
}

/** `next`, or `before` itself when every entry is still the same one. */
export function keepUnchanged<T>(before: T[], next: T[] = before): T[] {
  return next.length === before.length && next.every((entry, i) => entry === before[i]) ? before : next;
}

export function withPast(history: EditorHistory, before: EditorSnapshot): EditorSnapshot[] {
  return [...history.past, before].slice(-HISTORY_LIMIT);
}

/** Which undo step an edit belongs to. */
export interface EditStep {
  /** Edits with the same name that follow each other are one step. */
  name: string;
  /** ...as long as there is no longer pause than this between them. Without it they are until `closeStep`. */
  withinMs?: number;
}

let openStep: { name: string; at: number } | null = null;
let handlerStep: EditStep | null = null;

/** Ends the step that edits are being added to: the next edit starts one of its own. */
export function closeStep(): void {
  openStep = null;
  handlerStep = null;
}

/** Whether an edit goes on with the step before it. Every edit that is a step, or part of one, goes through here. */
export function continuesStep(step: EditStep | undefined): boolean {
  const now = Date.now();
  const continues =
    step !== undefined && openStep?.name === step.name && now - openStep.at <= (step.withinMs ?? Infinity);
  openStep = step ? { name: step.name, at: now } : null;
  return continues;
}

/**
 * The step a change of one item belongs to when its caller doesn't name one:
 * one step per field. Typing in the same field goes on in the same step, a
 * different field starts a new one. A setting in the widget's own panel also
 * starts a new one after a pause, since those fields don't say when they get
 * the focus.
 *
 * Everything written inside one handler stays in the same step, so undo can
 * never leave a multi-item edit (swapping two display fields' stack order) half
 * applied.
 */
export function fieldStep(item: OverlayItem, updates: Partial<OverlayItem>): EditStep {
  if (handlerStep) return handlerStep;
  const { config, ...rest } = updates;
  const fields = Object.keys(rest).sort();
  if (config !== undefined) fields.push(...changedConfigPaths(item.config, config).sort().map((path) => `config.${path}`));
  handlerStep = {
    name: `${item.id}|${fields.join(",")}`,
    withinMs: config === undefined ? undefined : CONFIG_HISTORY_COALESCE_MS,
  };
  queueMicrotask(() => {
    handlerStep = null;
  });
  return handlerStep;
}
