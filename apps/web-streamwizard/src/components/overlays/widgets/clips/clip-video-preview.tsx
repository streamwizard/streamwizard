"use client";

import { Loader2 } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { ClipsWidgetRenderer } from "@repo/ui/components/overlay/widgets/clips/ClipsWidgetRenderer";
import {
  DEFAULT_CLIPS_WIDGET_CONFIG,
  type ClipDisplayFieldLayout,
  type ClipsWidgetConfig,
  type DisplayFieldKey,
  resolvedDisplayFieldLocks,
  resolvedDisplayFieldOrder,
} from "@repo/ui/components/overlay/types/clips";
import { useClipFieldDrag } from "@/hooks/overlays/use-clip-field-drag";
import { useNextPreviewClip } from "@/hooks/overlays/use-next-preview-clip";
import type { EditorClipPlaybackControls } from "../../registry/overlay-widget-registry.types";

interface ClipVideoPreviewProps {
  config: ClipsWidgetConfig;
  /** On-screen px per content px; editor chrome divides by it to stay legible. */
  screenScale: number;
  editable?: boolean;
  /** When set with `onSelectField`, selection is controlled by the parent (e.g. overlay editor store). */
  selectedFieldKey?: DisplayFieldKey | null;
  /** Editor-only: pause / force-mute / autoplay state lives in the overlay store (not persisted). */
  editorClipPlayback?: EditorClipPlaybackControls;
  onSelectField?: (field: DisplayFieldKey | null) => void;
  onUpdateDisplayFieldLayout?: (
    field: DisplayFieldKey,
    layout: Partial<ClipDisplayFieldLayout>
  ) => void;
}

/**
 * The clips widget on the editor's canvas: the player of the live overlay, with
 * the boxes to select, move and resize its text fields on top.
 */
export function ClipVideoPreview({
  config,
  screenScale,
  editable = false,
  selectedFieldKey: selectedFieldKeyProp,
  editorClipPlayback,
  onSelectField,
  onUpdateDisplayFieldLayout,
}: ClipVideoPreviewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [internalSelectedField, setInternalSelectedField] =
    useState<DisplayFieldKey | null>(null);
  const selectionControlled = editable && onSelectField !== undefined;
  const selectedField = selectionControlled
    ? (selectedFieldKeyProp ?? null)
    : internalSelectedField;
  const setSelectedField = useCallback(
    (field: DisplayFieldKey | null) => {
      if (selectionControlled) onSelectField?.(field);
      else setInternalSelectedField(field);
    },
    [selectionControlled, onSelectField]
  );
  const displayFieldLocksMap = useMemo(
    () => resolvedDisplayFieldLocks(config),
    [config.displayFieldLocks]
  );

  const { fetchNextClip, status } = useNextPreviewClip(config);

  const getFieldLayout = useCallback(
    (field: DisplayFieldKey): ClipDisplayFieldLayout =>
      config.displayFieldLayouts?.[field] ?? DEFAULT_CLIPS_WIDGET_CONFIG.displayFieldLayouts[field],
    [config.displayFieldLayouts],
  );

  const { startFieldDrag } = useClipFieldDrag({
    editable,
    rootRef,
    displayFieldLocks: displayFieldLocksMap,
    getFieldLayout,
    onUpdateDisplayFieldLayout,
    onSelectField: setSelectedField,
  });

  const playerConfig = editorClipPlayback?.previewForceMute ? { ...config, clipMuted: true } : config;
  const editor = editorClipPlayback && {
    paused: editorClipPlayback.previewPaused,
    resumeTick: editorClipPlayback.resumeTick,
    onAutoplayBlocked: () => editorClipPlayback.setAutoplayBlocked(true),
  };

  return (
    <div
      ref={rootRef}
      className="w-full h-full relative bg-black/80 overflow-hidden"
      onClick={() => {
        if (editable) setSelectedField(null);
      }}
    >
      {status === "loading" && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Loader2 className="h-6 w-6 text-white/60 animate-spin" />
        </div>
      )}

      <ClipsWidgetRenderer config={playerConfig} fetchNextClip={fetchNextClip} editor={editor} />

      {/* Over the player's own message, which is too small to read once zoomed out. */}
      {status === "empty" && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-black">
          <span className="text-white/50 text-center px-2" style={{ fontSize: Math.max(10 / screenScale, 12) }}>
            No clips match filters
          </span>
        </div>
      )}

      {editable && status === "clip" && (
        <div className="absolute inset-0 z-10">
          {resolvedDisplayFieldOrder(config)
            .filter((field) => config.displayFields[field])
            .map((field) => {
              const layout = getFieldLayout(field);
              const selected = selectedField === field;
              const locked = displayFieldLocksMap[field];

              return (
                <div
                  key={field}
                  className={`absolute rounded ${selected ? "ring-1 ring-primary bg-primary/10" : "hover:ring-1 hover:ring-primary/50"}`}
                  style={{
                    left: `${layout.x}%`,
                    top: `${layout.y}%`,
                    width: `${layout.w}%`,
                    height: `${layout.h}%`,
                    cursor: locked ? "default" : "move",
                  }}
                  onMouseDown={(e) => startFieldDrag(e, field, "move")}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedField(field);
                  }}
                >
                  {selected && !locked && (
                    <div
                      className="absolute w-2.5 h-2.5 rounded-sm bg-primary right-0 bottom-0 cursor-se-resize"
                      onMouseDown={(e) => startFieldDrag(e, field, "resize")}
                    />
                  )}
                </div>
              );
            })}
        </div>
      )}
    </div>
  );
}
