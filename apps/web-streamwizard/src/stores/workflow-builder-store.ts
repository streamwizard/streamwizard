import { create } from "zustand";
import { getStep } from "@repo/workflows/catalog/registry";
import { type IfFails, type InsertPoint, insertStep, lostSteps, moveStep, removeStep, renameStep, setIfFails, setTrigger, updateStepConfig } from "@repo/workflows/definition/edit";
import { isBranching } from "@repo/workflows/definition/graph";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { startInTimeZone } from "@repo/workflows/definition/time-zone";
import type { CommandDraft } from "@/lib/commands/draft";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import { changedField } from "@/lib/workflows/changed-field";

/** What the step list adds to: a "+" on the canvas, or the trigger. */
type PickerTarget = { mode: "step"; at: InsertPoint } | { mode: "trigger" };

const UNDO_LIMIT = 50;

/** Typing goes on as one undo entry until it pauses this long. */
const BURST_MS = 1000;

/** An edit that also takes other steps away, waiting for the streamer's OK. */
export type LosingSteps = { why: "remove" | "end" | "path"; count: number; onConfirm(): void };

/** A command open in the panel. `start` is how it was opened: another `draft` is something not saved yet. */
export type EditingCommand = { id: string | null; start: CommandDraft; draft: CommandDraft };

type Saved = { name: string; definition: WorkflowDefinition };

/** Whether the editor differs from what was last loaded or saved: undoing back to it is clean again. */
export function differsFromSaved(saved: Saved, name: string, definition: WorkflowDefinition): boolean {
  return saved.name !== name || JSON.stringify(saved.definition) !== JSON.stringify(definition);
}

/** Whether the step list opens over the canvas on a phone or tablet: only from pressing a "+" until a step is picked or the list is closed. */
export function listOverCanvas({ picker, listAsked }: Pick<WorkflowBuilderState, "picker" | "listAsked">): boolean {
  return listAsked && picker !== null;
}

type WorkflowBuilderState = {
  name: string;
  definition: WorkflowDefinition;
  /** What was last loaded or saved. */
  saved: Saved;
  /** Unsaved edits: the editor differs from `saved`. */
  dirty: boolean;
  selectedId: string | null;
  picker: PickerTarget | null;
  /** The streamer asked for the step list (a "+"), and hasn't picked a step since. The list can stay aimed after that. */
  listAsked: boolean;
  /** The right panel shows the run history instead of the step list (when no step is selected). */
  showHistory: boolean;
  /** A step type being dragged from the step list: the "+" slots grow to take it. */
  dragging: string | null;
  /** The "+" a drag would land on right now (the nearest within reach). */
  dropAt: InsertPoint | null;
  /** What undo goes back to, newest last. Every new entry and every undo makes a new array. */
  past: Saved[];
  /** The field the newest entry is about while the streamer is still typing in it. */
  typing: { field: string; at: number } | null;
  load(name: string, definition: WorkflowDefinition): void;
  setName(name: string): void;
  /** Shows a step's settings; null goes back to the step list. */
  select(id: string | null): void;
  /** Aims the step list at a "+" or the trigger (and shows it); null stops aiming. */
  openPicker(target: PickerTarget | null): void;
  setShowHistory(show: boolean): void;
  setDragging(type: string | null): void;
  setDropAt(at: InsertPoint | null): void;
  /** Adds a step where the list is aimed. */
  pick(type: string): void;
  /** Adds a step at a "+" (a drop on the canvas). End asks first when steps come after it. */
  insertAt(at: InsertPoint, type: string): void;
  remove(id: string): void;
  /** Moves a step to a "+" (a card dragged on the canvas), keeping it selected. */
  move(id: string, at: InsertPoint): void;
  /** The step being dragged to a new place, or null. */
  movingId: string | null;
  setMoving(id: string | null): void;
  /** Saves a step's settings. Taking away a path with steps on it asks first. */
  setConfig(id: string, config: Record<string, unknown>): void;
  /**
   * Changes one setting, from what the step holds by then: a late answer never takes back a newer change.
   * `fit` changes other settings along with it, in the same undo step.
   */
  changeSetting(id: string, key: string, change: (now: unknown) => unknown, fit?: (config: Record<string, unknown>) => Record<string, unknown>): void;
  losing: LosingSteps | null;
  /** Asks for an OK before `onConfirm` takes steps away; null closes the question. */
  askLosing(losing: LosingSteps | null): void;
  /** What the workflow's date, time and weekday go by. */
  setTimeZone(timeZone: string): void;
  /** The step whose details window is open, or null. */
  detailsFor: string | null;
  openDetails(id: string | null): void;
  /** The command in the panel of the trigger, kept while another step is open. It has its own save, next to the workflow's. */
  editingCommand: EditingCommand | null;
  editCommand(command: EditingCommand | null): void;
  /** Goes up on every run message, so an open details window reloads its runs. */
  runTick: number;
  bumpRunTick(): void;
  /** Names a step; empty clears the name. */
  rename(id: string, label: string): void;
  /** What the run does when this step fails. */
  setIfFails(id: string, choice: IfFails): void;
  undo(): void;
  /** What was sent to the save is now the saved baseline; edits made while it ran stay unsaved. */
  markSaved(sent: { name: string; definition: WorkflowDefinition }): void;
};

/**
 * The builder's state: the definition being edited and the panel selection.
 * Every change goes through the pure edits in `@repo/workflows/definition/edit`,
 * so the canvas only ever shows a tree the validator understands.
 */
export const useWorkflowBuilderStore = create<WorkflowBuilderState>((set, get) => {
  /** Sets the definition (and anything else), keeping `dirty` true to what was saved. */
  function apply(definition: WorkflowDefinition, extra: Partial<WorkflowBuilderState> = {}) {
    const { saved, name } = get();
    set({ definition, dirty: differsFromSaved(saved, extra.name ?? name, definition), ...extra });
  }

  function commit(next: WorkflowDefinition, extra: Partial<WorkflowBuilderState> = {}) {
    const { name, definition, past } = get();
    apply(next, { past: [...past.slice(-(UNDO_LIMIT - 1)), { name, definition }], typing: null, ...extra });
  }

  /** An edit in a field: the first of a burst is an undo entry, the rest belong to it, so undo takes back a text and not a letter. */
  function edit(field: string, next: WorkflowDefinition, extra: Partial<WorkflowBuilderState> = {}) {
    const { typing } = get();
    const at = Date.now();
    if (typing?.field === field && at - typing.at < BURST_MS) apply(next, { typing: { field, at }, ...extra });
    else commit(next, { typing: { field, at }, ...extra });
  }

  /** For an edit that can take a path away: asks first when there are steps on it. */
  function commitPaths(next: WorkflowDefinition) {
    const count = lostSteps(get().definition, next).length;
    if (count > 0) set({ losing: { why: "path", count, onConfirm: () => commit(next) } });
    else commit(next);
  }

  return {
    name: "",
    definition: { schemaVersion: 1, nodes: [], edges: [] },
    saved: { name: "", definition: { schemaVersion: 1, nodes: [], edges: [] } },
    dirty: false,
    selectedId: null,
    picker: null,
    listAsked: false,
    showHistory: false,
    detailsFor: null,
    editingCommand: null,
    movingId: null,
    losing: null,
    runTick: 0,
    dragging: null,
    dropAt: null,
    past: [],
    typing: null,
    load: (name, definition) =>
      set({ name, definition, saved: { name, definition }, dirty: false, selectedId: null, picker: null, showHistory: false, detailsFor: null, editingCommand: null, losing: null, past: [], typing: null }),
    setName: (name) => edit("name", get().definition, { name }),
    openDetails: (detailsFor) => set({ detailsFor }),
    editCommand: (editingCommand) => set({ editingCommand }),
    askLosing: (losing) => set({ losing }),
    setTimeZone: (timeZone) => commit({ ...get().definition, timeZone }),
    setMoving: (movingId) => set({ movingId }),
    move: (id, at) => {
      const { definition } = get();
      const next = moveStep(definition, id, at);
      if (next !== definition) commit(next, { selectedId: id, picker: null });
    },
    bumpRunTick: () => set((s) => ({ runTick: s.runTick + 1 })),
    select: (selectedId) => set({ selectedId, listAsked: false }),
    openPicker: (picker) => set(picker ? { picker, listAsked: true, selectedId: null, showHistory: false } : { picker, listAsked: false }),
    setShowHistory: (showHistory) => set(showHistory ? { showHistory, selectedId: null } : { showHistory }),
    setDragging: (dragging) => set(dragging ? { dragging } : { dragging, dropAt: null }),
    setDropAt: (dropAt) => {
      const current = get().dropAt;
      if (current?.from !== dropAt?.from || current?.kind !== dropAt?.kind) set({ dropAt });
    },
    pick: (type) => {
      const { picker, definition, insertAt } = get();
      const hasTrigger = definition.nodes.some((n) => getStep(n.type)?.kind === "trigger");
      if (picker?.mode === "trigger" || !hasTrigger) {
        // The first trigger makes the workflow: it starts in the streamer's own timezone.
        const next = setTrigger(hasTrigger ? definition : { ...definition, timeZone: browserTimeZone() }, type);
        const trigger = next.nodes.find((n) => getStep(n.type)?.kind === "trigger");
        commit(trigger ? startInTimeZone(next, trigger.id, browserTimeZone()) : next, { picker: null, listAsked: false, selectedId: trigger?.id ?? null });
        return;
      }
      // A click adds only at the "+" the streamer picked, and only while that step is still there.
      const at = picker?.mode === "step" ? picker.at : null;
      if (at && definition.nodes.some((n) => n.id === at.from)) insertAt(at, type);
    },
    insertAt: (at, type) => {
      const { definition } = get();
      const { definition: next, nodeId } = insertStep(definition, at, type);
      const node = next.nodes.find((n) => n.id === nodeId);
      // The list stays aimed right after a plain step, so a few clicks build a line.
      const after = node && !isBranching(node) && type !== "flow.end" ? { mode: "step" as const, at: { from: nodeId, kind: "next" as const } } : null;
      const insert = () => commit(startInTimeZone(next, nodeId, browserTimeZone()), { picker: after, listAsked: false, selectedId: type === "flow.end" ? null : nodeId });
      const count = lostSteps(definition, next).length;
      if (count > 0) set({ losing: { why: "end", count, onConfirm: insert } });
      else insert();
    },
    remove: (id) => {
      const next = removeStep(get().definition, id);
      const { picker } = get();
      // A "+" under a removed step is gone too, so the list stops aiming at it.
      const aimed = picker?.mode === "step" && !next.nodes.some((n) => n.id === picker.at.from) ? null : picker;
      commit(next, { selectedId: null, picker: aimed });
    },
    setConfig: (id, config) => {
      const { definition } = get();
      const next = updateStepConfig(definition, id, config);
      // A path added or removed changes the steps: always an entry of its own.
      if (next.nodes.length !== definition.nodes.length) {
        commitPaths(next);
        return;
      }
      const field = changedField(definition.nodes.find((n) => n.id === id)?.config, config);
      if (field === null) apply(next);
      else edit(`${id}:config.${field}`, next);
    },
    changeSetting: (id, key, change, fit = (config) => config) => {
      const node = get().definition.nodes.find((n) => n.id === id);
      if (!node) return;
      const now = node.config[key];
      const value = change(now);
      const clears = value === now ? [] : (getStep(node.type)?.fields.find((field) => field.key === key)?.clears ?? []);
      const next = Object.entries({ ...node.config, [key]: value }).filter(([name, setting]) => setting !== undefined && !clears.includes(name));
      get().setConfig(id, fit(Object.fromEntries(next)));
    },
    rename: (id, label) => edit(`${id}:name`, renameStep(get().definition, id, label)),
    setIfFails: (id, choice) => commitPaths(setIfFails(get().definition, id, choice)),
    undo: () => {
      const { past, selectedId, picker } = get();
      const previous = past.at(-1);
      if (!previous) return;
      // The open panel stays open when its step is still there (undoing a removed path).
      const keep = selectedId !== null && previous.definition.nodes.some((n) => n.id === selectedId);
      // The list stops aiming at a "+" whose step the undo took away.
      const aimed = picker?.mode === "step" && !previous.definition.nodes.some((n) => n.id === picker.at.from) ? null : picker;
      apply(previous.definition, { name: previous.name, past: past.slice(0, -1), typing: null, selectedId: keep ? selectedId : null, picker: aimed });
    },
    markSaved: (sent) => {
      const { name, definition } = get();
      set({ saved: sent, dirty: differsFromSaved(sent, name, definition) });
    },
  };
});
