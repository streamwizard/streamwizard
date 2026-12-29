"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { LiveFeed, type LiveFeedSpec } from "../lib/live-feed";
import { subscribeToWsRoom } from "../lib/ws-store";
import type { OverlayScene } from "../types/item";
import { ALERT_TEST_BROWSER_EVENT, type AlertTestBrowserEventDetail } from "../widgets/alert/alert-widget-config";
import { useOverlayWsUrl } from "./use-overlay-ws-url";

/**
 * On the live overlay a test (Live mode) steps aside for the real data after
 * this long. The editor keeps it until the settings' reset.
 */
const DEMO_CLEAR_MS = 15_000;

export interface LiveWidgetSpec<TBody, TFetched, TState, TFrame> extends LiveFeedSpec<TBody, TFetched, TState, TFrame> {
  /** Left out by a widget without tests. */
  isDemoFrame?: (frame: TFrame) => boolean;
  /** Browser event (detail `{ sceneId }`) the settings send to drop the tests and read Twitch again. */
  resetEvent?: string;
}

/**
 * A Twitch-backed widget's live data: the real `state` comes from a LiveFeed.
 * Test frames (Live mode through the room, or Local mode as a browser event in
 * the editor) go to `demo`, apart from the real `state`, so the settings'
 * reset drops the tests while the real data keeps tracking underneath. On the
 * live overlay nobody is there to press reset, so tests clear themselves.
 *
 * `spec` must be stable (declare it at module level).
 */
export function useLiveWidgetState<TBody, TFetched, TState, TFrame>(
  spec: LiveWidgetSpec<TBody, TFetched, TState, TFrame>,
  { scene, isEditor }: { scene?: OverlayScene; isEditor: boolean },
) {
  const token = scene?.subscriber_token;
  const feed = useMemo(() => new LiveFeed(spec, { isEditor, token }), [spec, isEditor, token]);
  const { state, status } = useSyncExternalStore(feed.subscribe, feed.getSnapshot, feed.getSnapshot);
  useEffect(() => feed.start(), [feed]);

  const [demo, setDemo] = useState<TState>(spec.empty);
  const [demoAt, setDemoAt] = useState<number | null>(null);

  const apply = useCallback(
    (frame: TFrame) => {
      if (!spec.isDemoFrame?.(frame)) {
        feed.onFrame(frame);
        return;
      }
      const now = Date.now();
      setDemo((prev) => spec.applyFrame(prev, frame, now));
      setDemoAt(now);
    },
    [spec, feed],
  );

  // Live events over the scene's shared WS room.
  const wsUrl = useOverlayWsUrl();
  useEffect(() => {
    if (!token || !wsUrl) return;
    return subscribeToWsRoom(token, wsUrl, (raw) => apply(raw as TFrame));
  }, [token, wsUrl, apply]);

  // Editor: Local test fires arrive as a browser event.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onTest = (e: Event) => {
      const detail = (e as CustomEvent<AlertTestBrowserEventDetail>).detail;
      if (!detail || (scene && detail.sceneId !== scene.id)) return;
      apply(detail.message as TFrame);
    };
    window.addEventListener(ALERT_TEST_BROWSER_EVENT, onTest);
    return () => window.removeEventListener(ALERT_TEST_BROWSER_EVENT, onTest);
  }, [scene, apply]);

  // Editor: the settings' reset drops the tests and reads Twitch again.
  useEffect(() => {
    const { resetEvent } = spec;
    if (typeof window === "undefined" || !resetEvent) return;
    const onReset = (e: Event) => {
      const detail = (e as CustomEvent<{ sceneId: string }>).detail;
      if (!detail || (scene && detail.sceneId !== scene.id)) return;
      setDemo(spec.empty());
      setDemoAt(null);
      feed.reset();
    };
    window.addEventListener(resetEvent, onReset);
    return () => window.removeEventListener(resetEvent, onReset);
  }, [scene, spec, feed]);

  // Live overlay: nobody is there to press reset, so tests clear themselves.
  useEffect(() => {
    if (isEditor || demoAt === null) return;
    const id = setTimeout(() => {
      setDemo(spec.empty());
      setDemoAt(null);
    }, Math.max(0, demoAt + DEMO_CLEAR_MS - Date.now()));
    return () => clearTimeout(id);
  }, [isEditor, demoAt, spec]);

  return { state, demo, status };
}
