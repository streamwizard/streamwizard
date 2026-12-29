"use client";

import { useEffect, useMemo, useState, type ComponentType } from "react";
import { useGoogleFonts } from "../../hooks/use-google-font";
import { useLiveWidgetState } from "../../hooks/use-live-widget-state";
import type { OverlayItem, OverlayScene } from "../../types/item";
import { EditorHint } from "../editor-hint";
import { QueueColumns } from "./presets/QueueColumns";
import { QueueList } from "./presets/QueueList";
import { QueueStrip } from "./presets/QueueStrip";
import { GOAL_KEYFRAMES, type QueuePresetProps } from "./presets/shared";
import { QUEUE_LIVE } from "./queue-live";
import { EXAMPLE_QUEUE, buildQueueView, type QueueView } from "./queue-view";
import { normalizeQueueWidgetConfig, type QueueWidgetPreset } from "./queue-widget-config";

export interface QueueWidgetRendererProps {
  item: OverlayItem;
  /** Needed for the live WS subscription and the queue fetch on the overlay. */
  scene?: OverlayScene;
  /** Editor flag: fetches through the dashboard session, and draws an example while the queue is hidden. */
  isEditor?: boolean;
}

const IN_MS = 450;
const OUT_MS = 450;

const PRESETS: Record<QueueWidgetPreset, ComponentType<QueuePresetProps>> = {
  list: QueueList,
  columns: QueueColumns,
  strip: QueueStrip,
};

/** The view, and for `outMs` after it is gone the last one there was, for the exit animation. */
function useLastView(view: QueueView | null, outMs: number): { shown: QueueView | null; leaving: boolean } {
  const [last, setLast] = useState(view);
  if (view && view !== last) setLast(view);
  const leaving = !view && last !== null;
  useEffect(() => {
    if (!leaving) return;
    const id = setTimeout(() => setLast(null), outMs);
    return () => clearTimeout(id);
  }, [leaving, outMs]);
  return { shown: view ?? last, leaving };
}

export function QueueWidgetRenderer({ item, scene, isEditor = false }: QueueWidgetRendererProps) {
  const cfg = useMemo(() => normalizeQueueWidgetConfig(item.config), [item.config]);
  useGoogleFonts(useMemo(() => [cfg.fontFamily], [cfg.fontFamily]));
  const { state } = useLiveWidgetState(QUEUE_LIVE, { scene, isEditor });

  const view = useMemo(() => buildQueueView(state, cfg) ?? (isEditor ? buildQueueView(EXAMPLE_QUEUE, cfg) : null), [state, cfg, isEditor]);
  const { shown, leaving } = useLastView(view, cfg.animationOut === "none" ? 0 : OUT_MS);

  if (!shown) return isEditor ? <EditorHint title="Queue" body="Everything is switched off under Show." /> : null;

  const Preset = PRESETS[cfg.preset];
  const animation = leaving
    ? cfg.animationOut !== "none" && `sw-goal-out-${cfg.animationOut} ${OUT_MS}ms ease-in forwards`
    : cfg.animationIn !== "none" && `sw-goal-in-${cfg.animationIn} ${IN_MS}ms ease-out both`;
  return (
    <div className="sw-goal-motion" style={{ width: "100%", height: "100%", animation: animation || undefined }}>
      <style>{GOAL_KEYFRAMES}</style>
      <Preset view={shown} cfg={cfg} />
    </div>
  );
}
