"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { asCustomWidgetConfig } from "@repo/ui/components/overlay/types/item";
import type { CustomWidgetItemConfig } from "@repo/ui/components/overlay/types/widgets";
import type { OverlayCanvasProps } from "../../registry/overlay-widget-registry.types";
import { getOrCreateWidgetInstance } from "@/actions/widgets/widget-library";
import { useOverlayStore } from "@/stores/overlay-editor-store";
import { useWidget } from "@/lib/overlays/widget-cache";
import {
  CustomWidgetIframe,
  buildWidgetSrcdoc,
  mergeFieldValues,
  resolveWidgetTemplate,
} from "@repo/ui/overlay";
import type { CustomWidgetIframeHandle, WidgetFieldSchema } from "@repo/ui/overlay";
import { readWidgetFields } from "@/lib/widgets/widget-fields";
import { env } from "@/lib/env";
import { applyEditorStateWrite, useEditorStateData } from "@/components/shared/demo/editor-state-data";

/**
 * Reloading the document restarts the widget's script, so a slider drag waits
 * for the value to settle. Only widgets that ignore 'onFieldsUpdate' get this
 * far -- the rest already updated in place on the first tick.
 */
const PREVIEW_RELOAD_DEBOUNCE_MS = 300;

interface WidgetSource {
  html: string;
  js: string;
  extra_css: string;
  fields: WidgetFieldSchema;
}

function CustomWidgetCanvasInner({ item, scene }: OverlayCanvasProps) {
  const cfg = asCustomWidgetConfig(item.config);
  // Another row object once its author saves the code, also from another tab.
  const widget = useWidget(cfg.widget_id);
  const [source, setSource] = useState<WidgetSource | null>(null);
  // Values saved before they moved into the item config. Only consulted while
  // the config carries none of its own.
  const [legacyValues, setLegacyValues] = useState<Record<string, unknown>>({});
  const [srcdoc, setSrcdoc] = useState<string | null>(null);
  const [fieldData, setFieldData] = useState<Record<string, unknown>>({});
  const [reloadToken, setReloadToken] = useState(0);
  const iframeRef = useRef<CustomWidgetIframeHandle>(null);
  // Set by the widget's reply to the last push. Widgets that re-apply settings
  // themselves never need the reload.
  const appliedInPlaceRef = useRef(false);

  // Config objects are replaced rather than mutated, so this identity only
  // changes when a setting actually changes.
  const fieldValues = cfg.field_values ?? legacyValues;
  const hasBuiltRef = useRef(false);
  const isStored = useOverlayStore((state) => state.storedItemIds.has(item.id));

  // Real reads, editor-only writes: what this widget saves while previewing
  // lands in the scene's editor copy, never in the real store.
  const [stateData, updateStateData] = useEditorStateData(scene.id);
  const ownState = stateData.widgetState[item.id];
  const editorState = useMemo(
    () => ({ userState: stateData.userState, widgetState: ownState }),
    [stateData.userState, ownState]
  );
  // The widget's own writes come back here; anything else that changes its
  // blob came from the demo panel, and the widget only reads it on load.
  const lastWrittenRef = useRef(ownState);
  useEffect(() => {
    if (ownState === lastWrittenRef.current) return;
    lastWrittenRef.current = ownState;
    setReloadToken((n) => n + 1);
  }, [ownState]);

  useEffect(() => {
    if (!widget) return;
    let cancelled = false;

    async function load({ html, js, extra_css, fields }: WidgetSource) {
      if (!cfg.field_values && isStored) {
        const { data: instance } = await getOrCreateWidgetInstance(item.id, cfg.widget_id);
        if (cancelled) return;
        if (instance) setLegacyValues(instance.field_values ?? {});
      }

      hasBuiltRef.current = false;
      setSource({ html, js, extra_css, fields: readWidgetFields(fields) });
    }

    load(widget);
    return () => { cancelled = true; };
  // cfg.field_values and isStored only decide whether the legacy instance row is
  // worth fetching; re-running the load when a setting changes would reload the
  // widget on every edit.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [widget, item.id]);

  useEffect(() => {
    if (!source) return;
    const values = fieldValues;

    function build() {
      if (!source) return;
      hasBuiltRef.current = true;
      setSrcdoc(
        buildWidgetSrcdoc(
          source.html,
          source.js,
          source.extra_css,
          source.fields,
          values,
          env.NEXT_PUBLIC_OVERLAY_URL,
          env.NEXT_PUBLIC_ASSET_CDN_URL,
          { editor: true }
        )
      );
    }

    // Push the new values at the running document first: that's what updates a
    // widget whose settings only exist inside its own script, where the
    // generated document is byte-identical and a rebuild changes nothing.
    appliedInPlaceRef.current = false;
    setFieldData(mergeFieldValues(source.fields, values));

    // Nothing on screen yet — no state to preserve, so paint immediately.
    if (!hasBuiltRef.current) {
      build();
      return;
    }

    // CSS lands in place; HTML `{{key}}` substitutions need the new document.
    const { resolvedCss } = resolveWidgetTemplate(
      source.html,
      source.extra_css,
      source.fields,
      values
    );
    iframeRef.current?.postMessage({ type: "swPatchCss", css: resolvedCss });

    const timer = setTimeout(() => {
      // The widget re-applied the values itself, so leave its state alone.
      if (appliedInPlaceRef.current) return;
      build();
      // A JS-only field leaves the document unchanged, so setSrcdoc bails out
      // and the iframe never reloads on its own.
      setReloadToken((n) => n + 1);
    }, PREVIEW_RELOAD_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [source, fieldValues]);

  // Demo mode fan-out. Subscribed transiently rather than through the hook so a
  // 1 Hz simulator doesn't re-render every widget on the canvas each tick --
  // which also keeps it independent of this component's memo comparator.
  useEffect(
    () =>
      useOverlayStore.subscribe((state, prev) => {
        const demo = state.demoEvent;
        if (!demo || demo.seq === prev.demoEvent?.seq) return;
        iframeRef.current?.postMessage({
          type: "onEventReceived",
          payload: { listener: demo.listener, event: demo.event },
        });
      }),
    []
  );

  if (!cfg.widget_id) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-indigo-500/10">
        <p className="text-xs text-white/50 px-2 text-center">
          No widget selected — pick one in the inspector
        </p>
      </div>
    );
  }

  if (!srcdoc) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-indigo-500/10">
        <p className="text-xs text-white/40">Loading…</p>
      </div>
    );
  }

  return (
    <CustomWidgetIframe
      ref={iframeRef}
      srcdoc={srcdoc}
      fieldData={fieldData}
      reloadToken={reloadToken}
      onFieldDataApplied={(handled) => { appliedInPlaceRef.current = handled; }}
      editorState={editorState}
      onEditorStateWrite={(write) => {
        if (write.scope === "widget") lastWrittenRef.current = write.value;
        updateStateData((data) => applyEditorStateWrite(data, item.id, write));
      }}
      subscriberToken={scene.subscriber_token}
      sceneId={scene.id}
      // Without it the widget knows there is no saved state to read yet.
      overlayItemId={isStored ? item.id : undefined}
      className="w-full h-full"
      style={{ pointerEvents: "none" }}
      tabIndex={-1}
      title="custom widget preview"
    />
  );
}

export const CustomWidgetCanvas = memo(
  CustomWidgetCanvasInner,
  (prev, next) => {
    const prevCfg = prev.item.config as CustomWidgetItemConfig;
    const nextCfg = next.item.config as CustomWidgetItemConfig;
    return (
      prev.item.id === next.item.id &&
      prevCfg.widget_id === nextCfg.widget_id &&
      prevCfg.instance_id === nextCfg.instance_id &&
      JSON.stringify(prevCfg.field_values) === JSON.stringify(nextCfg.field_values)
    );
  }
);
