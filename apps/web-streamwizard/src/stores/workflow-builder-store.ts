import { create } from "zustand";
import { getStep } from "@repo/workflows/catalog/registry";
import { type InsertPoint, insertStep, removeStep, setTrigger, updateStepConfig } from "@repo/workflows/definition/edit";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";

/** What the step picker is open for: a new step at a "+", or a new trigger. */
type PickerTarget = { mode: "step"; at: InsertPoint } | { mode: "trigger" };

const UNDO_LIMIT = 50;

type WorkflowBuilderState = {
  name: string;
  definition: WorkflowDefinition;
  /** Unsaved edits since the last load or save. */
  dirty: boolean;
  selectedId: string | null;
  picker: PickerTarget | null;
  past: WorkflowDefinition[];
  load(name: string, definition: WorkflowDefinition): void;
  setName(name: string): void;
  select(id: string | null): void;
  openPicker(target: PickerTarget | null): void;
  pick(type: string): void;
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
    past: [],
    load: (name, definition) => set({ name, definition, dirty: false, selectedId: null, picker: null, past: [] }),
    setName: (name) => set({ name, dirty: true }),
    select: (selectedId) => set({ selectedId }),
    openPicker: (picker) => set({ picker }),
    pick: (type) => {
      const { picker, definition } = get();
      if (!picker) return;
      if (picker.mode === "trigger") {
        const next = setTrigger(definition, type);
        const trigger = next.nodes.find((n) => getStep(n.type)?.kind === "trigger");
        commit(next, { picker: null, selectedId: trigger?.id ?? null });
        return;
      }
      const { definition: next, nodeId } = insertStep(definition, picker.at, type);
      commit(next, { picker: null, selectedId: type === "flow.end" ? null : nodeId });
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
      const { selectedId } = get();
      const keep = selectedId !== null && previous.nodes.some((n) => n.id === selectedId);
      set({ definition: previous, past: past.slice(0, -1), dirty: true, selectedId: keep ? selectedId : null });
    },
    markSaved: () => set({ dirty: false }),
  };
});
