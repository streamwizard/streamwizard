import { create } from "zustand";
import type { FireMode } from "@/components/shared/demo/demo-fire";
import {
  getLibraryRootItemFactory,
  isRootLayerType,
  OVERLAY_WIDGET_DATA,
} from "@/components/overlays/registry/overlay-widget-data";
import { clampZoom } from "@/components/overlays/editor/canvas/canvas-zoom";
import {
  clampGridLineWidth,
  clampGridSize,
  loadCanvasPreferences,
  saveCanvasBackground,
  saveGridSettings,
  saveRulerCursor,
  saveSnapToItems,
  saveRulersVisible,
  saveEditorAudioMuted,
  type CanvasBackground,
  type GridSettings,
  type SnapAxes,
} from "@/components/overlays/editor/canvas/canvas-preferences";
import {
  rescaleItemsForResolution,
  type ResolutionChangeMode,
} from "@/components/overlays/editor/canvas/scene-resize";
import {
  alignUpdates,
  distributeUpdates,
  flipUpdates,
  matchSizeUpdates,
  selectionBounds,
  type AlignEdge,
  type DistributeAxis,
  type FlipAxis,
  type ItemLayoutUpdate,
  type MatchDimension,
} from "@/components/overlays/editor/canvas/selection-layout";
import {
  applyLayerOrder,
  buildDuplicate,
  cascadeIds,
  copyLabel,
  fromAbsoluteGeometry,
  newItemId,
  patchItem,
  patchSceneItem,
  pinToSceneEdge,
} from "@/components/overlays/editor/overlay-item-helpers";
import { type WorkflowUse, workflowsUsing } from "@/lib/overlays/workflow-uses";
import {
  clickSelection,
  cloneGroupSubtrees,
  drillSelection,
  groupItemIds,
  indexGroups,
  moveNodeToGroup as moveNodeInTree,
  nextGroupLabel,
  nodeItemIds,
  nodeParentId,
  normalizeLayerOrder,
  orderedChildren,
  pruneEmptyGroups,
  sanitizeGroups,
  selectionNodes,
  ungroup,
  wrapInGroup,
  type LayerNode,
} from "@/components/overlays/editor/layers/item-groups";
import { resolveAnchoredPosition, withAbsolutePosition } from "@repo/ui/overlay";
import type { RootOverlayItemType } from "@repo/ui/components/overlay/types/base";
import type {
  DisplayFieldKey,
} from "@repo/ui/components/overlay/types/clips";
import type {
  OverlayItem,
  OverlayItemGroup,
} from "@repo/ui/components/overlay/types/item";
import { asClipDisplayFieldConfig } from "@repo/ui/components/overlay/types/clips";
import type { EditorScene } from "@/lib/overlays/scene-version";
import {
  closeStep,
  continuesStep,
  fieldStep,
  keepUnchanged,
  sameSnapshot,
  sceneGroups,
  snapshotOf,
  withPast,
  type EditorHistory,
  type EditorSnapshot,
  type EditStep,
} from "./overlay-editor-history";

/**
 * Whatever the database holds, the editor works on a clean tree: no empty
 * groups, no dangling or circular references.
 */
function withCleanGroups(scene: EditorScene): EditorScene {
  const { items, groups } = sanitizeGroups(scene.items, sceneGroups(scene));
  return { ...scene, items, groups };
}

/**
 * Applies a structural edit: drops groups left empty and re-stacks so every
 * group is one contiguous block in layer order, which is what lets the layers
 * panel draw it as one row. `override` forces one container's child order.
 */
function restructure(
  scene: EditorScene,
  items: OverlayItem[],
  groups: OverlayItemGroup[],
  override?: { containerId: string | null; children: LayerNode[] }
): Pick<EditorScene, "items"> & { groups: OverlayItemGroup[] } {
  const kept = pruneEmptyGroups(items, groups);
  const order = normalizeLayerOrder(items, kept, override);
  return { items: applyLayerOrder(items, order), groups: kept };
}

export type LayerMove = "up" | "down" | "front" | "back";

const NUDGE_HISTORY_COALESCE_MS = 400;

/** What a plain left-drag on the canvas does: select drags widgets, hand drags the view. */
export type EditorTool = "select" | "hand";

interface OverlayEditorState {
  scene: EditorScene | null;
  selectedItemIds: string[];
  /** Whether there is unsaved work. Worked out on every change, never set. */
  isDirty: boolean;
  /** What the database holds, as far as the editor knows. Null when a save left that open. */
  saved: EditorSnapshot | null;
  /**
   * The scene as the save that is under way sent it, or null when there is
   * none. Editing goes on meanwhile, so `scene` can be ahead of it.
   */
  pendingSave: EditorScene | null;
  /** The scene as a save sent it that never got an answer. */
  unconfirmedSave: EditorScene | null;
  /** The items the database holds. Anything else on the canvas is new since the last save. */
  storedItemIds: ReadonlySet<string>;
  zoom: number;
  /** Undo/redo snapshots of the scene. Loading a scene starts an empty one; a save keeps it. */
  history: EditorHistory;
  /** Set by the canvas context menu "Rename" — the inspector focuses its Label input, then clears it. */
  renameRequestId: string | null;

  /**
   * Design-time canvas aids. The streamer's own working preferences: they never
   * reach the scene, the database or the live overlay.
   */
  canvasBackground: CanvasBackground;
  setCanvasBackground: (background: CanvasBackground) => void;
  snapToItems: SnapAxes;
  setSnapToItems: (axes: Partial<SnapAxes>) => void;
  grid: GridSettings;
  setGrid: (grid: Partial<GridSettings>) => void;
  rulersVisible: boolean;
  setRulersVisible: (visible: boolean) => void;
  rulerCursorVisible: boolean;
  setRulerCursorVisible: (visible: boolean) => void;

  /** Loads a scene: clean, with an empty undo stack. The answer to a save of the previous one is ignored. */
  setScene: (scene: EditorScene) => void;
  /** Puts unsaved work back over the stored scene. It is still unsaved. */
  restoreScene: (stored: EditorScene, unsaved: Partial<Pick<EditorScene, "items" | "groups" | "width" | "height">>) => void;
  /**
   * Hands out the scene to save, or null when nothing changed or a save is
   * already under way. After a save without an answer that is the same scene
   * once more: only then can the server tell a retry from someone else's save.
   */
  startSave: () => EditorScene | null;
  /**
   * Takes in the answer to a save. When the scene is still as it was sent, the
   * stored one takes its place and the editor is clean. Edits made since stay
   * as they are, unsaved.
   */
  finishSave: (sent: EditorScene, saved: EditorScene | null) => void;
  /** Ends a save that was refused. `version` is what is stored now, if the save got halfway. */
  failSave: (sent: EditorScene, version?: string) => void;
  /** Ends a save that got no answer, so it may or may not be stored. */
  loseSave: (sent: EditorScene) => void;
  selectItem: (id: string | null) => void;
  toggleSelectItem: (id: string) => void;
  setSelectedItems: (ids: string[]) => void;
  clearSelection: () => void;
  selectClipDisplayFieldForEdit: (
    parentClipItemId: string,
    fieldKey: DisplayFieldKey
  ) => void;
  /**
   * What a click on an item's canvas box selects: its outermost group, or a
   * sibling when the selection is already inside that group. `drill` (a
   * double-click) goes one level deeper; `toggle` adds or removes that unit.
   * Returns the new selection so a drag can start on it straight away.
   */
  selectFromCanvas: (itemId: string, mode: "click" | "toggle" | "drill") => string[];
  /** A layers-panel row: exactly that item, or every item of that group. */
  selectNode: (node: LayerNode, extend?: boolean) => void;
  setZoom: (zoom: number) => void;
  /**
   * Changes the scene's resolution in the editor only; the row is written on
   * the next save. One undo step covers the size and any repositioning.
   */
  setSceneResolution: (
    width: number,
    height: number,
    mode: ResolutionChangeMode
  ) => void;
  /**
   * Where the canvas's top-left sits inside the pane, in screen px. The pane
   * never scrolls: pan and zoom are the whole viewport, so the hand tool, the
   * wheel and cursor-anchored zoom all move the same two numbers.
   */
  panX: number;
  panY: number;
  setPan: (x: number, y: number) => void;
  /** Space and the middle button pan whatever the tool; this decides the plain left-drag. */
  activeTool: EditorTool;
  setActiveTool: (tool: EditorTool) => void;
  setRenameRequestId: (id: string | null) => void;

  /**
   * Says that the next edit starts an undo step of its own. A field calls it
   * when it gets the focus, a drag and a button when they are pressed. It adds
   * no step itself.
   */
  closeStep: () => void;
  undo: () => void;
  redo: () => void;

  /** `presetId` adds one of the widget's library presets instead of its plain default. */
  addItem: (type: RootOverlayItemType, presetId?: string) => void;
  addCustomWidget: (widgetId: string) => void;
  /**
   * Changes one item. Changes to the same field of an item that follow each
   * other are one undo step. `step` names the step instead, for a gesture that
   * changes several items; `history: false` adds none.
   */
  updateItem: (
    id: string,
    updates: Partial<OverlayItem>,
    options?: { history?: boolean; step?: string }
  ) => void;
  /** Both ask first (`removing`) when a workflow uses something that would go. */
  removeItem: (id: string) => void;
  removeSelectedItems: () => void;
  /** Which workflows use which elements (useWorkflowUses). */
  workflowUses: WorkflowUse[];
  setWorkflowUses: (uses: WorkflowUse[]) => void;
  /** A delete that waits for an answer, with the workflows it touches. */
  removing: { itemIds: Set<string>; workflows: string[] } | null;
  answerRemoving: (remove: boolean) => void;
  duplicateItem: (id: string) => void;
  duplicateSelectedItems: () => void;
  nudgeSelected: (dx: number, dy: number) => void;
  /** Multi-selection layout. Each is a single undo step. */
  alignSelected: (edge: AlignEdge) => void;
  distributeSelected: (axis: DistributeAxis) => void;
  matchSizeSelected: (dimension: MatchDimension) => void;
  /** Mirrors the selection; every unlocked item toggles its own flag. */
  flipSelected: (axis: FlipAxis) => void;
  /** The selected root items with absolute positions, for layout maths. */
  selectedRootItems: () => OverlayItem[];
  /** Applies layout patches whose `x`/`y` are absolute scene coordinates. */
  applyLayoutUpdates: (updates: ItemLayoutUpdate[]) => void;
  reorderItem: (id: string, direction: "up" | "down") => void;
  setLayerOrder: (orderedIdsTopFirst: string[]) => void;
  bringToFront: (id: string) => void;
  sendToBack: (id: string) => void;
  renameItem: (id: string, label: string) => void;
  toggleItemVisibility: (id: string) => void;
  toggleItemLock: (id: string) => void;

  /** User groups (SW-236). Each is one undo step. */
  groupSelected: () => void;
  ungroupSelected: () => void;
  renameGroup: (groupId: string, label: string) => void;
  /** Moves an item or group into another group, or out to the root with `null`. */
  moveNodeToGroup: (node: LayerNode, groupId: string | null) => void;
  /** Restacks one container's direct children (a layers-panel drag). */
  setChildOrder: (containerId: string | null, children: LayerNode[]) => void;
  /** Up/down/front/back among the node's siblings, never out of its group. */
  reorderNode: (node: LayerNode, move: LayerMove) => void;
  /** Hides every item of the group, or shows them all when all are hidden. Same for lock. */
  toggleGroupVisibility: (groupId: string) => void;
  toggleGroupLock: (groupId: string) => void;

  /**
   * Editor-only sound switch: alerts, clip previews and custom widgets on the
   * canvas. Kept across sessions; the live overlay never reads it.
   */
  editorAudioMuted: boolean;
  setEditorAudioMuted: (muted: boolean) => void;

  /** Editor-only: optional clip preview controls (pause / autoplay), not persisted. */
  editorClipPreviewPaused: boolean;
  setEditorClipPreviewPaused: (paused: boolean) => void;
  editorClipPreviewAutoplayBlocked: boolean;
  setEditorClipPreviewAutoplayBlocked: (blocked: boolean) => void;
  editorClipPreviewResumeTick: number;
  bumpEditorClipPreviewResume: () => void;
  attemptEditorClipPreviewUnblock: () => void;

  /**
   * Demo mode: the last fake event pushed at the canvas's widget iframes.
   * Editor-session only -- never enters history and never marks the scene
   * dirty, same as the clip preview controls above.
   *
   * Consumers compare `seq` and nothing else; firing the same event twice must
   * still deliver twice, which an equality check on the payload wouldn't do.
   */
  demoEvent: { listener: string; event: Record<string, unknown>; seq: number } | null;
  emitDemoEvent: (listener: string, event: Record<string, unknown>) => void;
  /**
   * Where test events go, shared by the demo bar and the alert box's own Test
   * buttons. It lives here rather than in the demo bar because the two panels
   * sit in different corners of the editor and must agree: a streamer who set
   * the bar to Live shouldn't find the alert inspector still firing locally.
   */
  demoFireMode: FireMode;
  setDemoFireMode: (mode: FireMode) => void;
  /** Ids of the simulators currently looping, so the toolbar can badge a count. */
  runningSimulatorIds: string[];
  setRunningSimulatorIds: (ids: string[]) => void;
}

/** What an edit makes of the overlay. A part it leaves out stays as it is. */
type SceneChange = Partial<EditorSnapshot>;

/**
 * Whether the overlay in the editor differs from the one that is stored. While
 * a save has no answer yet either of the two can be the stored one, so then it
 * has to be the same as both.
 */
function isUnsaved({ scene, saved, pendingSave, unconfirmedSave }: OverlayEditorState): boolean {
  if (!scene) return false;
  const current = snapshotOf(scene);
  const sent = pendingSave ?? unconfirmedSave;
  return !saved || !sameSnapshot(current, saved) || (sent !== null && !sameSnapshot(current, snapshotOf(sent)));
}

/** Every write to the scene or to a save goes through here, so `isDirty` is worked out and never set. */
function commit(partial: Partial<Omit<OverlayEditorState, "isDirty">>): void {
  useOverlayStore.setState((state) => ({ ...partial, isDirty: isUnsaved({ ...state, ...partial }) }));
}

/**
 * The one way to change the overlay. Keeps the state from before as an undo
 * step, unless the edit goes on with the last one (`step`) or isn't somebody's
 * edit at all (`history: false`). An edit that changes nothing leaves
 * everything as it was, redo included.
 */
function edit(
  change: (scene: EditorScene) => SceneChange | null,
  { step, history: isStep = true, selectedItemIds }: { step?: EditStep; history?: boolean; selectedItemIds?: string[] } = {}
): void {
  const { scene, history } = useOverlayStore.getState();
  const changed = scene && change(scene);
  if (!changed) return;

  const selection = selectedItemIds && { selectedItemIds };
  const before = snapshotOf(scene);
  const after: EditorSnapshot = {
    ...before,
    ...changed,
    items: keepUnchanged(before.items, changed.items),
    groups: keepUnchanged(before.groups, changed.groups),
  };
  if (sameSnapshot(before, after)) {
    if (selection) useOverlayStore.setState(selection);
    return;
  }

  const newStep = isStep && !continuesStep(step);
  commit({
    scene: { ...scene, ...after },
    ...(newStep && { history: { past: withPast(history, before), future: [] } }),
    ...selection,
  });
}

/** Undo and redo: puts a snapshot back. */
function restoreSnapshot(snapshot: EditorSnapshot, history: EditorHistory): void {
  closeStep();
  const { scene, selectedItemIds } = useOverlayStore.getState();
  const surviving = new Set(snapshot.items.map((i) => i.id));
  commit({
    scene: { ...scene!, ...snapshot },
    history,
    selectedItemIds: selectedItemIds.filter((id) => surviving.has(id)),
  });
}

/** Changes some items, each on its own. */
function editItems(patch: (item: OverlayItem) => Partial<OverlayItem> | null): void {
  edit(({ items }) => ({
    items: items.map((item) => {
      const updates = patch(item);
      return updates ? patchItem(item, updates) : item;
    }),
  }));
}

/** Applies layout patches whose `x`/`y` are absolute scene coordinates, as one step. */
function editLayout(updates: ItemLayoutUpdate[], step?: EditStep): void {
  edit(
    (scene) => ({
      items: updates.reduce((items, { id, updates: patch }) => {
        const item = items.find((i) => i.id === id);
        return item ? patchSceneItem({ ...scene, items }, id, fromAbsoluteGeometry(item, patch, scene)) : items;
      }, scene.items),
    }),
    { step }
  );
}

/** Every root item inside a group, at any depth. */
function groupMembers(groupId: string): OverlayItem[] {
  const { scene } = useOverlayStore.getState();
  if (!scene) return [];
  const ids = new Set(groupItemIds(groupId, scene.items, indexGroups(sceneGroups(scene))));
  return scene.items.filter((i) => ids.has(i.id));
}

function removeItems(itemIds: ReadonlySet<string>): void {
  const { selectedItemIds } = useOverlayStore.getState();
  edit(
    (scene) => {
      const items = scene.items.filter((i) => !itemIds.has(i.id));
      // A group whose items all went goes with them; undo brings both back.
      return { items, groups: pruneEmptyGroups(items, sceneGroups(scene)) };
    },
    { selectedItemIds: selectedItemIds.filter((id) => !itemIds.has(id)) }
  );
}

function askOrRemove(itemIds: Set<string>): void {
  const workflows = workflowsUsing(useOverlayStore.getState().workflowUses, itemIds);
  if (workflows.length > 0) useOverlayStore.setState({ removing: { itemIds, workflows } });
  else removeItems(itemIds);
}

/** The single-selection id when exactly one item is selected; feeds legacy single-select consumers. */
export function selectPrimarySelectedId(s: Pick<OverlayEditorState, "selectedItemIds">): string | null {
  return s.selectedItemIds.length === 1 ? s.selectedItemIds[0]! : null;
}

/**
 * Copies nodes: an item gets one copy, a group a copy of its whole subtree
 * under fresh group ids.
 *
 * A copy made inside a group stays in that group and is stacked just above
 * its original, so the group doesn't jump to the top of the layers. A copy of
 * an ungrouped item still goes on top, as it always has.
 */
function duplicateNodes(
  scene: EditorScene,
  nodes: LayerNode[]
): { change: SceneChange; selection: string[] } | null {
  const groups = sceneGroups(scene);
  const index = indexGroups(groups);
  const topGroupIds = nodes.filter((n) => n.kind === "group").map((n) => n.id);
  const cloned = cloneGroupSubtrees(
    topGroupIds,
    groups,
    () => crypto.randomUUID(),
    (g) => copyLabel(g.label)
  );

  let items = scene.items;
  let maxZ = items.reduce((max, item) => Math.max(max, item.z_index), 0);
  const selection: string[] = [];
  let stackedInPlace = false;

  for (const node of nodes) {
    for (const id of nodeItemIds(node, scene.items, index)) {
      const original = scene.items.find((i) => i.id === id);
      if (!original) continue;
      const grouped = node.kind === "group" || !!nodeParentId(node, scene.items, index);
      // buildDuplicate stacks at `maxZ + 1`; half a step above the original
      // puts the copy right on top of it until the re-stack makes it whole.
      const dup = buildDuplicate({ ...scene, items }, id, grouped ? original.z_index - 0.5 : maxZ);
      if (!dup) continue;
      const copies = dup.items.map((i) =>
        i.group_id && cloned.idMap.has(i.group_id)
          ? { ...i, group_id: cloned.idMap.get(i.group_id)! }
          : i
      );
      items = [...items, ...copies];
      selection.push(dup.parentId);
      if (grouped) stackedInPlace = true;
      else maxZ += 1;
    }
  }
  if (selection.length === 0) return null;

  const nextGroups = cloned.groups.length > 0 ? [...groups, ...cloned.groups] : groups;
  return {
    change: stackedInPlace ? restructure(scene, items, nextGroups) : { items, groups: nextGroups },
    selection,
  };
}

function duplicate(nodes: LayerNode[]): void {
  const { scene } = useOverlayStore.getState();
  const dup = scene && duplicateNodes(scene, nodes);
  if (dup) edit(() => dup.change, { selectedItemIds: dup.selection });
}

export const useOverlayStore = create<OverlayEditorState>((set, get) => ({
  scene: null,
  selectedItemIds: [],
  isDirty: false,
  saved: null,
  pendingSave: null,
  unconfirmedSave: null,
  storedItemIds: new Set(),
  zoom: 0.5,
  panX: 0,
  panY: 0,
  activeTool: "select",
  history: { past: [], future: [] },
  renameRequestId: null,

  ...(() => {
    const prefs = loadCanvasPreferences();
    return {
      canvasBackground: prefs.background,
      snapToItems: prefs.snapToItems,
      grid: prefs.grid,
      rulersVisible: prefs.rulers,
      rulerCursorVisible: prefs.rulerCursor,
      editorAudioMuted: prefs.audioMuted,
    };
  })(),

  setCanvasBackground: (background) => {
    saveCanvasBackground(background);
    set({ canvasBackground: background });
  },

  setSnapToItems: (axes) => {
    const next = { ...get().snapToItems, ...axes };
    saveSnapToItems(next);
    set({ snapToItems: next });
  },

  setGrid: (grid) => {
    const next = { ...get().grid, ...grid };
    next.size = clampGridSize(next.size);
    next.lineWidth = clampGridLineWidth(next.lineWidth);
    saveGridSettings(next);
    set({ grid: next });
  },

  setRulersVisible: (visible) => {
    saveRulersVisible(visible);
    set({ rulersVisible: visible });
  },

  setRulerCursorVisible: (visible) => {
    saveRulerCursor(visible);
    set({ rulerCursorVisible: visible });
  },

  setScene: (incoming) => {
    closeStep();
    const scene = withCleanGroups(incoming);
    const ids = new Set(scene.items.map((i) => i.id));
    commit({
      scene,
      saved: snapshotOf(scene),
      storedItemIds: ids,
      pendingSave: null,
      unconfirmedSave: null,
      selectedItemIds: get().selectedItemIds.filter((id) => ids.has(id)),
      history: { past: [], future: [] },
    });
  },

  restoreScene: (stored, unsaved) => {
    get().setScene(stored);
    commit({ scene: withCleanGroups({ ...stored, ...unsaved }), selectedItemIds: [] });
  },

  startSave: () => {
    const { scene, isDirty, pendingSave, unconfirmedSave } = get();
    if (!scene || !isDirty || pendingSave) return null;
    const sent = unconfirmedSave ?? scene;
    commit({ pendingSave: sent });
    return sent;
  },

  finishSave: (sent, saved) => {
    const { scene: current, pendingSave, selectedItemIds } = get();
    if (!current || pendingSave !== sent) return;

    const untouched = sameSnapshot(snapshotOf(current), snapshotOf(sent));
    // The next edit starts a step of its own instead of joining one from before the save.
    if (untouched) closeStep();
    const scene =
      untouched && saved ? withCleanGroups(saved) : { ...current, version: saved?.version ?? current.version };
    const ids = new Set(scene.items.map((i) => i.id));
    commit({
      scene,
      saved: snapshotOf(untouched ? scene : sent),
      storedItemIds: new Set((saved ?? sent).items.map((i) => i.id)),
      pendingSave: null,
      unconfirmedSave: null,
      selectedItemIds: selectedItemIds.filter((id) => ids.has(id)),
    });
  },

  failSave: (sent, version) => {
    const { scene, saved, pendingSave, unconfirmedSave } = get();
    if (!scene || pendingSave !== sent) return;
    commit({
      scene: version ? { ...scene, version } : scene,
      // Halfway, or after an earlier try without an answer, what is stored is anyone's guess.
      saved: version || unconfirmedSave ? null : saved,
      pendingSave: null,
      unconfirmedSave: null,
    });
  },

  loseSave: (sent) => {
    if (get().pendingSave !== sent) return;
    commit({ pendingSave: null, unconfirmedSave: sent });
  },

  selectItem: (id) => set({ selectedItemIds: id === null ? [] : [id] }),

  toggleSelectItem: (id) => {
    const { scene, selectedItemIds } = get();
    const item = scene?.items.find((i) => i.id === id);
    if (!item) return;
    // Clip children never participate in multi-selection.
    if (!isRootLayerType(item.type)) {
      set({ selectedItemIds: [id] });
      return;
    }
    const onlyRoots = selectedItemIds.filter((sid) => {
      const s = scene!.items.find((i) => i.id === sid);
      return s && isRootLayerType(s.type);
    });
    set({
      selectedItemIds: onlyRoots.includes(id)
        ? onlyRoots.filter((sid) => sid !== id)
        : [...onlyRoots, id],
    });
  },

  setSelectedItems: (ids) => set({ selectedItemIds: ids }),

  clearSelection: () => set({ selectedItemIds: [] }),

  selectClipDisplayFieldForEdit: (parentClipItemId, fieldKey) => {
    const { scene } = get();
    if (!scene) return;
    const child = scene.items.find(
      (i) =>
        i.type === "clip_display_field" &&
        asClipDisplayFieldConfig(i.config).parentClipItemId ===
          parentClipItemId &&
        asClipDisplayFieldConfig(i.config).fieldKey === fieldKey
    );
    if (child) set({ selectedItemIds: [child.id] });
  },

  selectFromCanvas: (itemId, mode) => {
    const { scene, selectedItemIds } = get();
    if (!scene) return selectedItemIds;
    const item = scene.items.find((i) => i.id === itemId);
    if (!item) return selectedItemIds;
    // Clip children have their own click handling and are never grouped.
    if (!isRootLayerType(item.type)) {
      set({ selectedItemIds: [itemId] });
      return [itemId];
    }

    const groups = sceneGroups(scene);
    let next: string[];
    if (mode === "drill") {
      next = drillSelection(itemId, selectedItemIds, scene.items, groups);
    } else if (mode === "toggle") {
      // The unit a plain click would pick, toggled as a whole, so a
      // Shift-click never splits a group.
      const unit = clickSelection(itemId, [], scene.items, groups);
      const roots = selectedItemIds.filter((sid) => {
        const s = scene.items.find((i) => i.id === sid);
        return s && isRootLayerType(s.type);
      });
      next = unit.every((id) => roots.includes(id))
        ? roots.filter((id) => !unit.includes(id))
        : [...roots, ...unit.filter((id) => !roots.includes(id))];
    } else {
      next = clickSelection(itemId, selectedItemIds, scene.items, groups);
    }
    set({ selectedItemIds: next });
    return next;
  },

  selectNode: (node, extend) => {
    const { scene, selectedItemIds } = get();
    if (!scene) return;
    const ids = nodeItemIds(node, scene.items, indexGroups(sceneGroups(scene)));
    if (!extend) {
      set({ selectedItemIds: ids });
      return;
    }
    const roots = selectedItemIds.filter((sid) => {
      const s = scene.items.find((i) => i.id === sid);
      return s && isRootLayerType(s.type);
    });
    set({
      selectedItemIds: ids.every((id) => roots.includes(id))
        ? roots.filter((id) => !ids.includes(id))
        : [...roots, ...ids.filter((id) => !roots.includes(id))],
    });
  },

  setZoom: (zoom) => set({ zoom: clampZoom(zoom) }),

  setSceneResolution: (width, height, mode) =>
    edit((scene) =>
      scene.width === width && scene.height === height
        ? null
        : {
            width,
            height,
            items:
              mode === "scale"
                ? rescaleItemsForResolution(scene.items, scene, { width, height })
                : scene.items,
          }
    ),

  setPan: (x, y) => set({ panX: x, panY: y }),

  setActiveTool: (tool) => set({ activeTool: tool }),

  setRenameRequestId: (id) => set({ renameRequestId: id }),

  closeStep,

  undo: () => {
    const { scene, history } = get();
    const previous = history.past.at(-1);
    if (!scene || !previous) return;
    restoreSnapshot(previous, {
      past: history.past.slice(0, -1),
      future: [...history.future, snapshotOf(scene)],
    });
  },

  redo: () => {
    const { scene, history } = get();
    const next = history.future.at(-1);
    if (!scene || !next) return;
    restoreSnapshot(next, {
      past: withPast(history, snapshotOf(scene)),
      future: history.future.slice(0, -1),
    });
  },

  addItem: (type, presetId) => {
    const { scene } = get();
    if (!scene) return;

    const createRootItems = getLibraryRootItemFactory(type, presetId);
    if (!createRootItems) return;

    const maxZ = scene.items.reduce((max, item) => Math.max(max, item.z_index), 0);
    const newItems = createRootItems({ scene, nextId: newItemId, maxZ });
    if (newItems.length === 0) return;

    edit(({ items }) => ({ items: [...items, ...newItems] }), { selectedItemIds: [newItems[0]!.id] });
  },

  addCustomWidget: (widgetId) => {
    const { scene } = get();
    if (!scene) return;

    const maxZ = scene.items.reduce((max, item) => Math.max(max, item.z_index), 0);
    const newItems = OVERLAY_WIDGET_DATA.custom_widget.createRootItems({ scene, nextId: newItemId, maxZ });
    if (newItems.length === 0) return;

    // Patch the widget_id into the config immediately so the canvas renders it right away
    const item = { ...newItems[0]!, config: { ...newItems[0]!.config, widget_id: widgetId } };

    edit(({ items }) => ({ items: [...items, item] }), { selectedItemIds: [item.id] });
  },

  updateItem: (id, updates, { history, step } = {}) => {
    const target = get().scene?.items.find((i) => i.id === id);
    if (!target) return;
    const ownStep = history === false ? undefined : fieldStep(target, updates);
    edit((scene) => ({ items: patchSceneItem(scene, id, updates) }), {
      history,
      step: step === undefined ? ownStep : { name: step },
    });
  },

  removeItem: (id) => {
    const { scene } = get();
    if (scene) askOrRemove(cascadeIds(scene, id));
  },

  workflowUses: [],
  setWorkflowUses: (workflowUses) => set({ workflowUses }),
  removing: null,
  answerRemoving: (remove) => {
    const { removing } = get();
    set({ removing: null });
    if (remove && removing) removeItems(removing.itemIds);
  },

  removeSelectedItems: () => {
    const { scene, selectedItemIds } = get();
    if (!scene || selectedItemIds.length === 0) return;

    // A selected clip child is "deleted" by hiding it (matches layers-panel semantics).
    const single =
      selectedItemIds.length === 1
        ? scene.items.find((i) => i.id === selectedItemIds[0])
        : undefined;
    if (single && !isRootLayerType(single.type)) {
      const parentId = asClipDisplayFieldConfig(single.config).parentClipItemId;
      edit((current) => ({ items: patchSceneItem(current, single.id, { is_visible: false }) }), {
        selectedItemIds: parentId ? [parentId] : [],
      });
      return;
    }

    const idsToRemove = new Set<string>();
    for (const id of selectedItemIds) {
      const item = scene.items.find((i) => i.id === id);
      if (!item || !isRootLayerType(item.type)) continue;
      for (const rid of cascadeIds(scene, id)) idsToRemove.add(rid);
    }
    if (idsToRemove.size > 0) askOrRemove(idsToRemove);
  },

  duplicateItem: (id) => duplicate([{ kind: "item", id }]),

  duplicateSelectedItems: () => {
    const { scene, selectedItemIds } = get();
    if (!scene) return;
    // A wholly selected group is copied as a group; anything else item by item.
    duplicate(selectionNodes(selectedItemIds, scene.items, sceneGroups(scene)));
  },

  nudgeSelected: (dx, dy) => {
    const { scene, selectedItemIds } = get();
    if (!scene) return;

    const movable = selectedItemIds
      .map((id) => scene.items.find((i) => i.id === id))
      .filter(
        (i): i is OverlayItem =>
          !!i && isRootLayerType(i.type) && !i.is_locked
      );

    // Arrow keys move on screen, so the step is applied to the absolute
    // position: bumping a right-anchored offset would send it the wrong way.
    const updates = movable.map((item) => {
      const position = resolveAnchoredPosition(item, scene);
      return { id: item.id, updates: { x: position.x + dx, y: position.y + dy } };
    });
    // Holding an arrow key produces one history entry per burst, not per press.
    editLayout(updates, { name: "nudge", withinMs: NUDGE_HISTORY_COALESCE_MS });
  },

  alignSelected: (edge) => {
    const { scene, applyLayoutUpdates, selectedRootItems } = get();
    if (!scene) return;
    const items = selectedRootItems();
    if (items.length === 0) return;

    // A lone item is pinned to the scene edge, same as the inspector's scene
    // layout tools, so it stays there when the resolution changes. Two or more
    // align to each other, which is a plain move.
    if (items.length === 1) {
      const item = items[0]!;
      if (item.is_locked) return;
      edit((current) => ({ items: patchSceneItem(current, item.id, pinToSceneEdge(edge)) }));
      return;
    }

    const bounds = selectionBounds(items);
    if (!bounds) return;
    applyLayoutUpdates(alignUpdates(items, edge, bounds));
  },

  distributeSelected: (axis) => {
    const { applyLayoutUpdates, selectedRootItems } = get();
    applyLayoutUpdates(distributeUpdates(selectedRootItems(), axis));
  },

  matchSizeSelected: (dimension) => {
    const { applyLayoutUpdates, selectedItemIds, selectedRootItems } = get();
    const primaryId = selectedItemIds[0];
    if (!primaryId) return;
    applyLayoutUpdates(matchSizeUpdates(selectedRootItems(), primaryId, dimension));
  },

  flipSelected: (axis) => {
    const { applyLayoutUpdates, selectedRootItems } = get();
    applyLayoutUpdates(flipUpdates(selectedRootItems(), axis));
  },

  /**
   * The selected items that can actually be laid out; clip children can't.
   * Positions are absolute so the layout maths can read rects straight off
   * them; `applyLayoutUpdates` converts the results back.
   */
  selectedRootItems: () => {
    const { scene, selectedItemIds } = get();
    if (!scene) return [];
    return selectedItemIds
      .map((id) => scene.items.find((i) => i.id === id))
      .filter((i): i is OverlayItem => !!i && isRootLayerType(i.type))
      .map((i) => withAbsolutePosition(i, scene));
  },

  applyLayoutUpdates: (updates) => editLayout(updates),

  reorderItem: (id, direction) => {
    const { scene, reorderNode } = get();
    const item = scene?.items.find((i) => i.id === id);
    if (!item || !isRootLayerType(item.type)) return;
    reorderNode({ kind: "item", id }, direction);
  },

  setLayerOrder: (orderedIdsTopFirst) =>
    // A free-form order may split a group; re-stacking keeps each one whole.
    edit((scene) => restructure(scene, applyLayerOrder(scene.items, orderedIdsTopFirst), sceneGroups(scene))),

  bringToFront: (id) => get().reorderNode({ kind: "item", id }, "front"),

  sendToBack: (id) => get().reorderNode({ kind: "item", id }, "back"),

  renameItem: (id, label) => editItems((i) => (i.id === id ? { label } : null)),

  toggleItemVisibility: (id) => editItems((i) => (i.id === id ? { is_visible: !i.is_visible } : null)),

  toggleItemLock: (id) => editItems((i) => (i.id === id ? { is_locked: !i.is_locked } : null)),

  groupSelected: () =>
    edit((scene) => {
      const groups = sceneGroups(scene);
      const nodes = selectionNodes(get().selectedItemIds, scene.items, groups);
      if (nodes.length === 0) return null;

      const next = wrapInGroup(nodes, scene.items, groups, {
        id: crypto.randomUUID(),
        scene_id: scene.id,
        label: nextGroupLabel(groups),
      });
      return restructure(scene, next.items, next.groups);
    }),

  ungroupSelected: () =>
    edit((scene) => {
      const groups = sceneGroups(scene);
      const groupIds = selectionNodes(get().selectedItemIds, scene.items, groups)
        .filter((n) => n.kind === "group")
        .map((n) => n.id);
      // Only the tree changes: positions and stacking stay exactly as they were,
      // and the selection keeps the same items.
      return groupIds.length === 0 ? null : ungroup(groupIds, scene.items, groups);
    }),

  renameGroup: (groupId, label) =>
    edit((scene) => {
      const next = label.trim().slice(0, 100);
      if (!next) return null;
      return {
        groups: sceneGroups(scene).map((g) => (g.id === groupId && g.label !== next ? { ...g, label: next } : g)),
      };
    }),

  moveNodeToGroup: (node, groupId) =>
    edit((scene) => {
      const groups = sceneGroups(scene);
      const next = moveNodeInTree(node, groupId, scene.items, groups);
      const stays = keepUnchanged(scene.items, next.items) === scene.items && keepUnchanged(groups, next.groups) === groups;
      return stays ? null : restructure(scene, next.items, next.groups);
    }),

  setChildOrder: (containerId, children) =>
    edit((scene) => restructure(scene, scene.items, sceneGroups(scene), { containerId, children })),

  reorderNode: (node, move) => {
    const { scene, setChildOrder } = get();
    if (!scene) return;
    const groups = sceneGroups(scene);
    const containerId = nodeParentId(node, scene.items, indexGroups(groups));
    const children = orderedChildren(containerId, scene.items, groups);
    const idx = children.findIndex((c) => c.kind === node.kind && c.id === node.id);
    if (idx === -1) return;

    const next = [...children];
    const [moved] = next.splice(idx, 1);
    const target =
      move === "front" ? 0
      : move === "back" ? next.length
      : move === "up" ? idx - 1
      : idx + 1;
    if (target < 0 || target > next.length || target === idx) return;
    next.splice(target, 0, moved!);
    setChildOrder(containerId, next);
  },

  toggleGroupVisibility: (groupId) => {
    const members = groupMembers(groupId);
    const is_visible = members.every((i) => !i.is_visible);
    editItems((i) => (members.includes(i) ? { is_visible } : null));
  },

  toggleGroupLock: (groupId) => {
    const members = groupMembers(groupId);
    const is_locked = members.some((i) => !i.is_locked);
    editItems((i) => (members.includes(i) ? { is_locked } : null));
  },

  editorClipPreviewPaused: false,
  setEditorClipPreviewPaused: (paused) =>
    set({
      editorClipPreviewPaused: paused,
      ...(!paused ? { editorClipPreviewAutoplayBlocked: false } : {}),
    }),

  setEditorAudioMuted: (muted) => {
    saveEditorAudioMuted(muted);
    set({ editorAudioMuted: muted });
  },

  editorClipPreviewAutoplayBlocked: false,
  setEditorClipPreviewAutoplayBlocked: (blocked) =>
    set({ editorClipPreviewAutoplayBlocked: blocked }),

  editorClipPreviewResumeTick: 0,
  bumpEditorClipPreviewResume: () =>
    set((s) => ({ editorClipPreviewResumeTick: s.editorClipPreviewResumeTick + 1 })),

  attemptEditorClipPreviewUnblock: () =>
    set((s) => ({
      editorClipPreviewAutoplayBlocked: false,
      editorClipPreviewPaused: false,
      editorClipPreviewResumeTick: s.editorClipPreviewResumeTick + 1,
    })),

  demoFireMode: "local",
  setDemoFireMode: (mode) => set({ demoFireMode: mode }),

  demoEvent: null,
  emitDemoEvent: (listener, event) =>
    set((s) => ({
      demoEvent: { listener, event, seq: (s.demoEvent?.seq ?? 0) + 1 },
    })),

  runningSimulatorIds: [],
  setRunningSimulatorIds: (ids) => set({ runningSimulatorIds: ids }),
}));
