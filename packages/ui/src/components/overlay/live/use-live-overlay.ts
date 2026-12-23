"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { OverlayItemLiveState } from "@repo/schemas/overlay-live";
import { useOverlayWsUrl } from "../hooks/use-overlay-ws-url";
import { loadWithRetry } from "../../../lib/load-with-retry";
import { subscribeToWsRoom, wsStatusFromMessage } from "../lib/ws-store";
import type { OverlayItem, OverlayScene } from "../types/item";
import { addNewItems, isShown, liveFrame, mergeLiveStates, visibilityChanges, withLiveText, type LiveStates } from "./live-state";

const FADE_MS = 300;
/** Overlays that lost their connection together don't all ask again in the same second. */
const RECONNECT_SPREAD_MS = 10_000;

const NONE: ReadonlySet<string> = new Set();

export interface LiveOverlayLoad {
  items: OverlayItem[];
  liveStates: OverlayItemLiveState[];
}

/**
 * The elements to draw on a live overlay: the design, with what workflows
 * changed on top. Changes arrive over the scene's socket. `reload` gets the
 * overlay again after a lost connection, and when an element has to appear
 * that the page never got (hidden ones aren't sent). It throws when it
 * couldn't: the overlay stays as it is and asks again later.
 */
export function useLiveOverlay({
  scene,
  items: loadedItems,
  liveStates,
  reload,
}: {
  scene: OverlayScene;
  items: OverlayItem[];
  liveStates: OverlayItemLiveState[];
  reload(): Promise<LiveOverlayLoad>;
}): { items: OverlayItem[]; states: LiveStates; layerStyle(item: OverlayItem): CSSProperties | undefined } {
  const [items, setItems] = useState(loadedItems);
  const [states, setStates] = useState<LiveStates>(() => mergeLiveStates(new Map(), liveStates, Date.now()));
  // Fading out: still drawn, on their way to gone.
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(NONE);
  // Came on while the overlay was open, so they fade in. An element that was there already doesn't blink.
  const [arrived, setArrived] = useState<ReadonlySet<string>>(NONE);
  const wsUrl = useOverlayWsUrl();
  const token = scene.subscriber_token;

  const itemsRef = useRef(items);
  const statesRef = useRef(states);
  useEffect(() => {
    itemsRef.current = items;
    statesRef.current = states;
  }, [items, states]);

  const apply = useCallback((incoming: OverlayItemLiveState[]) => {
    const now = Date.now();
    const next = mergeLiveStates(statesRef.current, incoming, now);
    const { came, gone } = visibilityChanges(itemsRef.current, statesRef.current, next);
    statesRef.current = next;
    setStates(next);
    if (came.length > 0) setArrived((ids) => new Set([...ids, ...came]));
    if (gone.length === 0) return;
    setLeaving((ids) => new Set([...ids, ...gone]));
    setTimeout(() => setLeaving((ids) => new Set([...ids].filter((id) => !gone.includes(id)))), FADE_MS);
  }, []);

  useEffect(() => {
    if (!token || !wsUrl) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelLoad = () => {};
    let opened = false;

    const onLoaded = (loaded: LiveOverlayLoad) => {
      const held = itemsRef.current;
      itemsRef.current = addNewItems(held, loaded.items);
      setItems(itemsRef.current);
      setArrived((ids) => new Set([...ids, ...itemsRef.current.slice(held.length).map((item) => item.id)]));
      apply(loaded.liveStates);
    };
    const stopReload = () => {
      clearTimeout(timer);
      cancelLoad();
    };

    const reloadIn = (ms: number) => {
      stopReload();
      timer = setTimeout(() => {
        cancelLoad = loadWithRetry(reload, { label: "live overlay", onLoaded });
      }, ms);
    };

    const unsubscribe = subscribeToWsRoom(token, wsUrl, (raw) => {
      if (wsStatusFromMessage(raw) === "connected") {
        // Also the first time: something may have changed between loading the page and getting here.
        reloadIn(opened ? Math.random() * RECONNECT_SPREAD_MS : 0);
        opened = true;
        return;
      }
      const frame = liveFrame(raw, scene.id);
      if (!frame) return;
      if (frame.kind === "items_added") return reloadIn(0);
      const { state } = frame;
      apply([state]);
      if (state.visible !== false && !itemsRef.current.some((item) => item.id === state.itemId)) reloadIn(0);
    });
    return () => {
      stopReload();
      unsubscribe();
    };
  }, [token, wsUrl, scene.id, reload, apply]);

  const drawn = useMemo(
    () => items.filter((item) => isShown(item, states) || leaving.has(item.id)).map((item) => withLiveText(item, states)),
    [items, states, leaving],
  );

  const layerStyle = useCallback(
    (item: OverlayItem): CSSProperties | undefined => {
      if (!isShown(item, states)) return { opacity: 0, transition: `opacity ${FADE_MS}ms ease` };
      return arrived.has(item.id) ? { animation: `sw-live-in ${FADE_MS}ms ease` } : undefined;
    },
    [states, arrived],
  );

  return { items: drawn, states, layerStyle };
}
