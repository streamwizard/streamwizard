import { create } from "zustand";
import { getStep } from "@repo/workflows/catalog/registry";
import { type InsertPoint, insertStep, removeStep, setTrigger, updateStepConfig } from "@repo/workflows/definition/edit";
import { isBranching } from "@repo/workflows/definition/graph";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { endOfMainPath } from "@/lib/workflows/step-sheet";

/** What the step sheet adds to: a "+" on the canvas, or the trigger. Null: the end of the main line. */
type PickerTarget = { mode: "step"; at: InsertPoint } | { mode: "trigger" };

const UNDO_LIMIT = 50;

type WorkflowBuilderState = {
  name: string;
  definition: WorkflowDefinition;
  /** Unsaved edits since the last load or save. */
  dirty: boolean;
  selectedId: string | null;
  picker: PickerTarget | null;
  /** The step sheet is open (it stays open while steps are added). */
  sheetOpen: boolean;
  /** A step type being dragged from the sheet: the "+" slots grow to take it. */
  dragging: string | null;
  /** The "+" a drag would land on right now (the nearest within reach). */
  dropAt: InsertPoint | null;
  past: WorkflowDefinition[];
  load(name: string, definition: WorkflowDefinition): void;
  setName(name: string): void;
  select(id: string | null): void;
  /** Opens the sheet aimed at a "+" or the trigger; null closes it. */
  openPicker(target: PickerTarget | null): void;
  setSheetOpen(open: boolean): void;
  setDragging(type: string | null): void;
  setDropAt(at: InsertPoint | null): void;
  /** Adds a step where the sheet is aimed, or at the end of the main line. */
  pick(type: string): void;
  /** Adds a step at a "+" (a drop on the canvas). */
  insertAt(at: InsertPoint, type: string): void;
  remove(id: string): void;
  setConfig(id: string, config: Record<string, unknown>): void;
  undo(): void;
  markSaved(): void;
};

/**
 * The builder's state: the definition being edited and the panel selection.
 * Every change goes through the pure edits in `@repo/workflows/definition/edit`,
 * so the canvas only ever shows a tree the validator understands.
 */
export const useWorkflowBuilderStore = create<WorkflowBuilderState>((set, get) => {
  function commit(next: WorkflowDefinition, extra: Partial<WorkflowBuilderState> = {}) {
    const { definition, past } = get();
    set({ definition: next, past: [...past.slice(-(UNDO_LIMIT - 1)), definition], dirty: true, ...extra });
  }

  return {
    name: "",
    definition: { schemaVersion: 1, nodes: [], edges: [] },
    dirty: false,
    selectedId: null,
    picker: null,
    sheetOpen: false,
    dragging: null,
    dropAt: null,
    past: [],
    load: (name, definition) => set({ name, definition, dirty: false, selectedId: null, picker: null, sheetOpen: false, past: [] }),
    setName: (name) => set({ name, dirty: true }),
    select: (selectedId) => set({ selectedId }),
    openPicker: (picker) => set({ picker, sheetOpen: picker !== null }),
    setSheetOpen: (sheetOpen) => set(sheetOpen ? { sheetOpen } : { sheetOpen, picker: null }),
    setDragging: (dragging) => set(dragging ? { dragging } : { dragging, dropAt: null }),
    setDropAt: (dropAt) => {
      const current = get().dropAt;
      if (current?.from !== dropAt?.from || current?.kind !== dropAt?.kind) set({ dropAt });
    },
    pick: (type) => {
      const { picker, definition, insertAt } = get();
      const hasTrigger = definition.nodes.some((n) => getStep(n.type)?.kind === "trigger");
      if (picker?.mode === "trigger" || !hasTrigger) {
        const next = setTrigger(definition, type);
        const trigger = next.nodes.find((n) => getStep(n.type)?.kind === "trigger");
        commit(next, { picker: null, selectedId: trigger?.id ?? null });
        return;
      }
      const at = picker?.at ?? endOfMainPath(definition);
      if (at) insertAt(at, type);
    },
    insertAt: (at, type) => {
      const { definition: next, nodeId } = insertStep(get().definition, at, type);
      const node = next.nodes.find((n) => n.id === nodeId);
      // The sheet stays aimed right after a plain step, so a few clicks build a line.
      const after = node && !isBranching(node) && type !== "flow.end" ? { mode: "step" as const, at: { from: nodeId, kind: "next" as const } } : null;
      commit(next, { picker: after, selectedId: type === "flow.end" ? null : nodeId });
    },
    remove: (id) => commit(removeStep(get().definition, id), { selectedId: null }),
    setConfig: (id, config) => {
      const { definition } = get();
      const next = updateStepConfig(definition, id, config);
      // A path added or removed changes the steps, and Ctrl+Z brings them back;
      // typing in a field shouldn't fill the undo stack one letter at a time.
      if (next.nodes.length !== definition.nodes.length) commit(next);
      else set({ definition: next, dirty: true });
    },
    undo: () => {
      const { past } = get();
      const previous = past.at(-1);
      if (!previous) return;
      // The open panel stays open when its step is still there (undoing a removed path).
      const { selectedId, picker } = get();
      const keep = selectedId !== null && previous.nodes.some((n) => n.id === selectedId);
      // The sheet stops aiming at a "+" whose step the undo took away.
      const aimed = picker?.mode === "step" && !previous.nodes.some((n) => n.id === picker.at.from) ? null : picker;
      set({ definition: previous, past: past.slice(0, -1), dirty: true, selectedId: keep ? selectedId : null, picker: aimed });
    },
    markSaved: () => set({ dirty: false }),
  };
});
