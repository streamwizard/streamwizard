"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@repo/ui";
import { Input } from "@repo/ui";
import { Label } from "@repo/ui";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@repo/ui";
import { Separator } from "@repo/ui";
import { TooltipProvider } from "@repo/ui";
import type { Database } from "@repo/supabase/types/supabase";
import {
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignHorizontalDistributeCenter,
  AlignVerticalDistributeCenter,
  Copy,
  FlipHorizontal2,
  FlipVertical2,
  Group,
  LayoutTemplate,
  Maximize2,
  StretchHorizontal,
  StretchVertical,
  Trash2,
  Ungroup,
} from "lucide-react";
import type { OverlayItem, OverlayItemGroup } from "@repo/ui/components/overlay/types/item";
import { NO_CROP, getAnchor, type CropInsets } from "@repo/ui/overlay";
import { isRootLayerType } from "@/components/overlays/registry/overlay-widget-data";
import { getOverlayWidgetDefinition } from "@/components/overlays/registry/overlay-widget-registry";
import { AnchorPicker } from "@/components/overlays/editor/inspector/anchor-picker";
import { InspectorHint } from "@/components/overlays/editor/inspector/inspector-hint";
import { InspectorSection } from "@/components/shared/inspector-section";
import { LabelField } from "@/components/overlays/editor/inspector/label-field";
import { WorkflowChangeNote } from "@/components/overlays/editor/inspector/workflow-change-note";
import { NumberField } from "@/components/overlays/editor/inspector/number-field";
import { MIN_DISTRIBUTE_ITEMS } from "@/components/overlays/editor/canvas/selection-layout";
import { selectedGroupId } from "@/components/overlays/editor/layers/item-groups";
import { selectPrimarySelectedId, useOverlayStore } from "@/stores/overlay-editor-store";
import { useInspectorCommands } from "@/hooks/overlays/use-inspector-commands";

interface EditorInspectorProps {
  clipFolders: Database["public"]["Tables"]["clip_folders"]["Row"][];
  /** Elements a workflow has changed on stream. */
  changedItemIds: string[];
}

export function EditorInspector({ clipFolders, changedItemIds }: EditorInspectorProps) {
  const {
    scene,
    selectedItemIds,
    renameRequestId,
    setRenameRequestId,
    duplicateSelectedItems,
    removeSelectedItems,
    alignSelected,
    distributeSelected,
    matchSizeSelected,
    flipSelected,
    groupSelected,
    ungroupSelected,
  } = useOverlayStore();

  const selectedItemId = selectPrimarySelectedId({ selectedItemIds });
  const selectedItem = scene?.items.find((i) => i.id === selectedItemId);

  const labelInputRef = useRef<HTMLInputElement>(null);
  // Held here, above the per-item panel: someone placing widgets by number
  // opens Advanced once, not again for every widget they click.
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // Canvas context-menu "Rename" focuses the Label input.
  useEffect(() => {
    if (renameRequestId && renameRequestId === selectedItemId) {
      labelInputRef.current?.focus();
      labelInputRef.current?.select();
      setRenameRequestId(null);
    }
  }, [renameRequestId, selectedItemId, setRenameRequestId]);

  if (selectedItemIds.length > 1) {
    const canDistribute = selectedItemIds.length >= MIN_DISTRIBUTE_ITEMS;
    const groupId = scene
      ? selectedGroupId(selectedItemIds, scene.items, scene.groups ?? [])
      : null;
    const group = groupId ? scene?.groups?.find((g) => g.id === groupId) : undefined;

    return (
      <div className="p-4 space-y-4">
        <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
          {group ? "Group" : "Selection"}
        </h3>
        {group ? (
          // Keyed on the label too, so a rename from the layers panel or undo
          // resets the draft.
          <GroupNameField key={`${group.id}:${group.label}`} group={group} />
        ) : null}
        <p className="text-sm text-foreground">
          {selectedItemIds.length} items {group ? "in this group" : "selected"}
        </p>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full h-9"
          title={group ? "Ctrl+Shift+G" : "Ctrl+G"}
          onClick={() => (group ? ungroupSelected() : groupSelected())}
        >
          {group ? (
            <>
              <Ungroup className="mr-2 h-4 w-4" />
              Ungroup
            </>
          ) : (
            <>
              <Group className="mr-2 h-4 w-4" />
              Group these
            </>
          )}
        </Button>

        <div className="space-y-2">
          <Label className="text-xs">Align to each other</Label>
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                ["left", "Align left", AlignHorizontalJustifyStart],
                ["hcenter", "Align horizontal center", AlignHorizontalJustifyCenter],
                ["right", "Align right", AlignHorizontalJustifyEnd],
                ["top", "Align top", AlignVerticalJustifyStart],
                ["vcenter", "Align vertical center", AlignVerticalJustifyCenter],
                ["bottom", "Align bottom", AlignVerticalJustifyEnd],
              ] as const
            ).map(([edge, label, Icon]) => (
              <Button
                key={edge}
                type="button"
                variant="outline"
                size="icon"
                className="h-9"
                aria-label={label}
                title={label}
                onClick={() => alignSelected(edge)}
              >
                <Icon className="h-4 w-4" />
              </Button>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <Label className="text-xs">Space evenly</Label>
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9"
              disabled={!canDistribute}
              title={
                canDistribute
                  ? "Equal gaps left to right"
                  : "Select at least three items"
              }
              onClick={() => distributeSelected("horizontal")}
            >
              <AlignHorizontalDistributeCenter className="mr-2 h-4 w-4" />
              Across
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9"
              disabled={!canDistribute}
              title={
                canDistribute
                  ? "Equal gaps top to bottom"
                  : "Select at least three items"
              }
              onClick={() => distributeSelected("vertical")}
            >
              <AlignVerticalDistributeCenter className="mr-2 h-4 w-4" />
              Down
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          <Label className="text-xs">Match the first one you picked</Label>
          <div className="grid grid-cols-3 gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 text-xs"
              title="Match its width"
              onClick={() => matchSizeSelected("width")}
            >
              <StretchHorizontal className="mr-1.5 h-3.5 w-3.5" />
              Width
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 text-xs"
              title="Match its height"
              onClick={() => matchSizeSelected("height")}
            >
              <StretchVertical className="mr-1.5 h-3.5 w-3.5" />
              Height
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 text-xs"
              title="Fit inside its box, proportions kept"
              onClick={() => matchSizeSelected("both")}
            >
              <Maximize2 className="mr-1.5 h-3.5 w-3.5" />
              Both
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          <Label className="text-xs">Flip</Label>
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9"
              title="Mirror each one left to right"
              onClick={() => flipSelected("horizontal")}
            >
              <FlipHorizontal2 className="mr-2 h-4 w-4" />
              Horizontal
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9"
              title="Mirror each one top to bottom"
              onClick={() => flipSelected("vertical")}
            >
              <FlipVertical2 className="mr-2 h-4 w-4" />
              Vertical
            </Button>
          </div>
        </div>

        <Separator />

        <div className="flex flex-col gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => duplicateSelectedItems()}
          >
            <Copy className="mr-2 h-3.5 w-3.5" />
            Duplicate all
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-destructive hover:text-destructive"
            onClick={() => removeSelectedItems()}
          >
            <Trash2 className="mr-2 h-3.5 w-3.5" />
            Delete all
          </Button>
        </div>
        <p className="text-[11px] text-muted-foreground leading-snug">
          Drag on the canvas to move all selected items together. Locked items
          stay put. Select a single item to edit its properties.
        </p>
      </div>
    );
  }

  if (!selectedItem) {
    return (
      <div className="p-4 text-center text-muted-foreground text-sm">
        <p className="mt-12">Select an item on the canvas to edit its properties.</p>
      </div>
    );
  }

  // The single-item panel lives in its own component so its hooks — including
  // useInspectorCommands, which needs a non-null item — are never called behind
  // the two early returns above. Keying on the item id resets the panel's own
  // state when the selection changes, no syncing effect needed.
  // The provider is what lets the panel's "?" hints open; Radix needs one above.
  return (
    <TooltipProvider delayDuration={200}>
      <SelectedItemInspector
        key={selectedItem.id}
        item={selectedItem}
        clipFolders={clipFolders}
        changedByWorkflow={changedItemIds.includes(selectedItem.id)}
        labelInputRef={labelInputRef}
        advancedOpen={advancedOpen}
        onAdvancedOpenChange={setAdvancedOpen}
      />
    </TooltipProvider>
  );
}

function SelectedItemInspector({
  item,
  clipFolders,
  changedByWorkflow,
  labelInputRef,
  advancedOpen,
  onAdvancedOpenChange,
}: {
  item: OverlayItem;
  clipFolders: EditorInspectorProps["clipFolders"];
  changedByWorkflow: boolean;
  labelInputRef: React.RefObject<HTMLInputElement | null>;
  advancedOpen: boolean;
  onAdvancedOpenChange: (open: boolean) => void;
}) {
  const { scene, updateItem, pushHistory, flipSelected } = useOverlayStore();
  const def = getOverlayWidgetDefinition(item.type);
  const [sceneLayoutOpen, setSceneLayoutOpen] = useState(false);

  const {
    sceneW,
    sceneH,
    designSize,
    itemScale,
    cropInsets,
    isCropped,
    layoutTarget,
    layoutLocked,
    handleUpdate,
    setScalePercent,
    setRenderedWidth,
    setRenderedHeight,
    setCropInset,
    applyCrop,
    setDesignWidth,
    setDesignHeight,
    fit,
    align,
    setAnchor,
  } = useInspectorCommands(item, scene ?? null);

  const Settings = def?.SettingsPanel;
  // Children mirror their parent's anchor, so the item's own is the one to show.
  const anchor = getAnchor(item);

  return (
    <div className="p-4 space-y-5">
      {changedByWorkflow && <WorkflowChangeNote itemId={item.id} />}
      <div>
        <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-3">
          Properties
        </h3>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-xs">Label</Label>
            <LabelField
              label={item.label}
              inputRef={labelInputRef}
              onFocus={() => pushHistory()}
              onChange={(label) => handleUpdate({ label })}
            />
          </div>

          {/*
            Position, size and the rest of the geometry are set by dragging on
            the canvas far more often than by number, so they wait behind
            Advanced and the widget's own settings sit right under its name.
          */}
          <InspectorSection
            title="Advanced"
            open={advancedOpen}
            onOpenChange={onAdvancedOpenChange}
          >
            <div className="space-y-3">
              {/* X and Y are distances from the pinned edge, so the labels say
                  which one whenever it is not the usual top-left. */}
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <Label className="text-xs">
                    X
                    {anchor.x !== "left" && (
                      <span className="font-normal text-muted-foreground">
                        {" "}
                        from {anchor.x}
                      </span>
                    )}
                  </Label>
                  <NumberField
                    value={Math.round(item.x)}
                    onFocus={() => pushHistory()}
                    onCommit={(x) => handleUpdate({ x })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">
                    Y
                    {anchor.y !== "top" && (
                      <span className="font-normal text-muted-foreground">
                        {" "}
                        from {anchor.y === "center" ? "middle" : anchor.y}
                      </span>
                    )}
                  </Label>
                  <NumberField
                    value={Math.round(item.y)}
                    onFocus={() => pushHistory()}
                    onCommit={(y) => handleUpdate({ y })}
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Label className="text-xs">Pinned to</Label>
                  <InspectorHint label="About pinning">
                    The edge X and Y are measured from. Pin a widget bottom-right
                    and it stays in that corner when you change the scene&apos;s
                    resolution or view it in portrait. Picking a pin doesn&apos;t
                    move the widget.
                  </InspectorHint>
                </div>
                <AnchorPicker
                  value={anchor}
                  disabled={layoutLocked}
                  onChange={(next) => {
                    pushHistory();
                    setAnchor({ anchor_x: next.x, anchor_y: next.y });
                  }}
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <Label className="text-xs">Width</Label>
                  <NumberField
                    value={Math.round(item.w)}
                    min={1}
                    onFocus={() => pushHistory()}
                    onCommit={setRenderedWidth}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Height</Label>
                  <NumberField
                    value={Math.round(item.h)}
                    min={1}
                    onFocus={() => pushHistory()}
                    onCommit={setRenderedHeight}
                  />
                </div>
              </div>

              {/* Flip goes through the store's selection action, which is what
                  makes it one undo step and skips a locked item. A clip display
                  field mirrors with its parent, so it gets no buttons of its own. */}
              {isRootLayerType(item.type) && (
                <div className="space-y-1.5">
                  <Label className="text-xs">Flip</Label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Button
                      type="button"
                      variant={item.flip_h ? "secondary" : "outline"}
                      size="sm"
                      className="h-8"
                      aria-pressed={item.flip_h}
                      disabled={item.is_locked}
                      title="Mirror left to right"
                      onClick={() => flipSelected("horizontal")}
                    >
                      <FlipHorizontal2 className="mr-2 h-4 w-4" />
                      Horizontal
                    </Button>
                    <Button
                      type="button"
                      variant={item.flip_v ? "secondary" : "outline"}
                      size="sm"
                      className="h-8"
                      aria-pressed={item.flip_v}
                      disabled={item.is_locked}
                      title="Mirror top to bottom"
                      onClick={() => flipSelected("vertical")}
                    >
                      <FlipVertical2 className="mr-2 h-4 w-4" />
                      Vertical
                    </Button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <Label className="text-xs">Rotation</Label>
                  <NumberField
                    value={item.rotation}
                    min={-360}
                    max={360}
                    onFocus={() => pushHistory()}
                    onCommit={(rotation) => handleUpdate({ rotation })}
                    className="pr-6"
                    adornment={
                      <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                        °
                      </span>
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Opacity</Label>
                  <NumberField
                    value={Math.round(item.opacity * 100)}
                    min={0}
                    max={100}
                    onFocus={() => pushHistory()}
                    onCommit={(percent) => handleUpdate({ opacity: percent / 100 })}
                    className="pr-6"
                    adornment={
                      <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                        %
                      </span>
                    }
                  />
                </div>
              </div>

              <div className="space-y-2 pt-0.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Label className="text-xs">Scene layout</Label>
                    <InspectorHint label="About scene layout">
                      Pin the widget to a scene edge or the center, or fit the full
                      width or height. A pinned widget stays on that edge when the
                      scene&apos;s resolution changes.
                    </InspectorHint>
                  </div>
                  <Popover open={sceneLayoutOpen} onOpenChange={setSceneLayoutOpen}>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="h-8 w-8 shrink-0"
                        disabled={layoutLocked}
                        aria-label="Open scene layout tools"
                      >
                        <LayoutTemplate className="h-4 w-4" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-auto p-3">
                      <p className="text-xs font-medium text-foreground mb-2">
                        Snap to scene ({sceneW}×{sceneH})
                      </p>
                      <div className="flex flex-col gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="h-9 w-full"
                          disabled={layoutLocked}
                          aria-label="Fit to screen"
                          onClick={() => {
                            fit("scene");
                            setSceneLayoutOpen(false);
                          }}
                        >
                          <Maximize2 className="h-4 w-4" />
                        </Button>
                        <div className="grid grid-cols-2 gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-9 w-full"
                            disabled={layoutLocked}
                            aria-label="Full width"
                            onClick={() => {
                              fit("width");
                              setSceneLayoutOpen(false);
                            }}
                          >
                            <StretchHorizontal className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-9 w-full"
                            disabled={layoutLocked}
                            aria-label="Full height"
                            onClick={() => {
                              fit("height");
                              setSceneLayoutOpen(false);
                            }}
                          >
                            <StretchVertical className="h-4 w-4" />
                          </Button>
                        </div>
                        <div className="grid grid-cols-3 gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-9"
                            disabled={layoutLocked}
                            aria-label="Align left"
                            onClick={() => {
                              align("left");
                              setSceneLayoutOpen(false);
                            }}
                          >
                            <AlignHorizontalJustifyStart className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-9"
                            disabled={layoutLocked}
                            aria-label="Align horizontal center"
                            onClick={() => {
                              align("hcenter");
                              setSceneLayoutOpen(false);
                            }}
                          >
                            <AlignHorizontalJustifyCenter className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-9"
                            disabled={layoutLocked}
                            aria-label="Align right"
                            onClick={() => {
                              align("right");
                              setSceneLayoutOpen(false);
                            }}
                          >
                            <AlignHorizontalJustifyEnd className="h-4 w-4" />
                          </Button>
                        </div>
                        <div className="grid grid-cols-3 gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-9"
                            disabled={layoutLocked}
                            aria-label="Align top"
                            onClick={() => {
                              align("top");
                              setSceneLayoutOpen(false);
                            }}
                          >
                            <AlignVerticalJustifyStart className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-9"
                            disabled={layoutLocked}
                            aria-label="Align vertical center"
                            onClick={() => {
                              align("vcenter");
                              setSceneLayoutOpen(false);
                            }}
                          >
                            <AlignVerticalJustifyCenter className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-9"
                            disabled={layoutLocked}
                            aria-label="Align bottom"
                            onClick={() => {
                              align("bottom");
                              setSceneLayoutOpen(false);
                            }}
                          >
                            <AlignVerticalJustifyEnd className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-3 leading-snug max-w-56">
                        Unlock the layer to use these tools.
                        {layoutTarget.id !== item.id ? (
                          <>
                            {" "}
                            Affects the{" "}
                            <span className="font-medium text-foreground">
                              clips widget
                            </span>{" "}
                            frame.
                          </>
                        ) : null}
                      </p>
                    </PopoverContent>
                  </Popover>
                </div>
              </div>

              {/*
                Scale, frame and crop all reshape the box that Width and Height
                already describe, so they wait behind a section until wanted.
              */}
              <InspectorSection title="Scale & crop">
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1.5">
                      <Label className="text-xs">Size</Label>
                      <NumberField
                        value={Math.round(itemScale * 100)}
                        min={1}
                        onFocus={() => pushHistory()}
                        onCommit={setScalePercent}
                        className="pr-6"
                        adornment={
                          <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                            %
                          </span>
                        }
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">&nbsp;</Label>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-8 w-full text-xs"
                        disabled={item.is_locked || itemScale === 1}
                        onClick={() => {
                          pushHistory();
                          setScalePercent(100);
                        }}
                      >
                        Reset to 100%
                      </Button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <Label className="text-xs">Frame width</Label>
                        <InspectorHint label="About the frame">
                          The box the widget lays itself out in. Widen it to give text
                          more room to wrap. The text itself stays the same size.
                        </InspectorHint>
                      </div>
                      <NumberField
                        value={Math.round(designSize.w)}
                        min={1}
                        onFocus={() => pushHistory()}
                        onCommit={setDesignWidth}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Frame height</Label>
                      <NumberField
                        value={Math.round(designSize.h)}
                        min={1}
                        onFocus={() => pushHistory()}
                        onCommit={setDesignHeight}
                      />
                    </div>
                  </div>

                  <div className="space-y-2 pt-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Label className="text-xs">Crop</Label>
                        <InspectorHint label="About crop">
                          Trim what you don&apos;t need, then drag a corner to stretch
                          the rest back out. That zooms in without leaving the canvas.
                          Hold Alt and drag a handle to crop on the canvas.
                        </InspectorHint>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={item.is_locked || !isCropped}
                        onClick={() => {
                          pushHistory();
                          applyCrop(NO_CROP);
                        }}
                      >
                        Reset
                      </Button>
                    </div>
                    <div className="grid grid-cols-4 gap-2">
                      {(
                        [
                          ["top", "Top"],
                          ["right", "Right"],
                          ["bottom", "Bottom"],
                          ["left", "Left"],
                        ] as const
                      ).map(([edge, label]) => (
                        <div key={edge} className="space-y-1.5">
                          <Label className="text-[10px] text-muted-foreground">
                            {label}
                          </Label>
                          <NumberField
                            min={0}
                            value={Math.round(cropInsets[edge])}
                            onFocus={() => pushHistory()}
                            onCommit={(inset) => setCropInset(edge, inset)}
                            className="px-2"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </InspectorSection>

              <div className="space-y-1.5">
                <Label className="text-xs">Z-Index</Label>
                <NumberField
                  value={item.z_index}
                  onFocus={() => pushHistory()}
                  onCommit={(z_index) => handleUpdate({ z_index })}
                />
              </div>
            </div>
          </InspectorSection>
        </div>
      </div>

      {Settings ? (
        <>
          <Separator />
          <Settings
            item={item}
            updateItem={updateItem}
            clipFolders={clipFolders}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * The selected group's name. Commits on Enter or blur, like the layers row,
 * and takes focus when the canvas menu's Rename asks for it.
 */
function GroupNameField({ group }: { group: OverlayItemGroup }) {
  const { renameGroup, renameRequestId, setRenameRequestId } = useOverlayStore();
  const [draft, setDraft] = useState(group.label);
  const inputRef = useRef<HTMLInputElement>(null);
  // Escape blurs too; this keeps that blur from saving the abandoned text.
  const cancelledRef = useRef(false);

  useEffect(() => {
    if (renameRequestId === group.id) {
      inputRef.current?.focus();
      inputRef.current?.select();
      setRenameRequestId(null);
    }
  }, [renameRequestId, group.id, setRenameRequestId]);

  const commit = () => {
    if (!cancelledRef.current && draft.trim()) renameGroup(group.id, draft);
    else setDraft(group.label);
    cancelledRef.current = false;
  };

  return (
    <div className="space-y-1.5">
      <Label htmlFor="group-name" className="text-xs">
        Name
      </Label>
      <Input
        id="group-name"
        ref={inputRef}
        value={draft}
        maxLength={100}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            cancelledRef.current = true;
            e.currentTarget.blur();
          }
        }}
        className="h-8"
      />
    </div>
  );
}
