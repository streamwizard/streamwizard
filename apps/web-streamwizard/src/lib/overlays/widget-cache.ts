"use client";

import { useEffect, useSyncExternalStore } from "react";
import { getWidget } from "@/actions/widgets/widget-library";
import type { Widget } from "@/types/widgets";

/**
 * The canvas item and the inspector both need the same widget row, and a scene
 * can hold several items pointing at one widget. Without a cache that's one
 * request per component mount -- which is why settings only appeared once the
 * widget was clicked.
 *
 * Module scope on purpose: the editor is a single page. A widget row changes
 * when its author saves it in the widget editor, in this tab or in another one.
 * `cacheSavedWidget` brings that save to every open overlay editor.
 */
const widgets = new Map<string, Widget>();
const inFlight = new Map<string, Promise<Widget | null>>();
const subscribers = new Set<() => void>();

/** Carries saved widgets to this browser's other tabs. */
const SAVED_CHANNEL = "streamwizard:widget-saved";
let savedElsewhere: BroadcastChannel | null = null;

function notify() {
  for (const fn of subscribers) fn();
}

/** Keeps the newest of a row and what is cached, whichever order they arrive in. */
function store(row: Widget): boolean {
  const cached = widgets.get(row.id);
  if (cached && Date.parse(cached.updated_at) >= Date.parse(row.updated_at)) return false;
  widgets.set(row.id, row);
  return true;
}

/** Seeds rows already fetched elsewhere (server prefetch, widget picker list). */
export function primeWidgetCache(rows: Widget[]) {
  const stored = rows.filter(store);
  if (stored.length > 0) notify();
}

/** A widget as the author just saved it, for this tab and for the overlay editors open in other tabs. */
export function cacheSavedWidget(row: Widget) {
  primeWidgetCache([row]);
  const channel = new BroadcastChannel(SAVED_CHANNEL);
  channel.postMessage(row);
  channel.close();
}

/**
 * The newest known version of a loaded row. Going back to a page can show it as
 * it was loaded earlier, from before a save.
 */
export function newestWidget(row: Widget): Widget {
  const cached = widgets.get(row.id);
  return cached && Date.parse(cached.updated_at) > Date.parse(row.updated_at) ? cached : row;
}

export function getCachedWidget(id: string): Widget | undefined {
  return widgets.get(id);
}

/** Fetches once per id, even when several components ask at the same moment. */
export function fetchWidget(id: string): Promise<Widget | null> {
  const cached = widgets.get(id);
  if (cached) return Promise.resolve(cached);

  const pending = inFlight.get(id);
  if (pending) return pending;

  const request = getWidget(id)
    .then(({ data }) => {
      if (data) primeWidgetCache([data]);
      return data;
    })
    .finally(() => {
      inFlight.delete(id);
    });

  inFlight.set(id, request);
  return request;
}

/** Warms the cache for every widget a scene references. */
export function prefetchWidgets(ids: string[]) {
  for (const id of ids) {
    if (id) void fetchWidget(id);
  }
}

export function subscribeToWidgets(onChange: () => void) {
  subscribers.add(onChange);
  if (!savedElsewhere) {
    savedElsewhere = new BroadcastChannel(SAVED_CHANNEL);
    savedElsewhere.onmessage = ({ data }: MessageEvent<Widget>) => {
      // Only the widgets this tab uses; it fetches any other when it needs it.
      if (widgets.has(data.id) || inFlight.has(data.id)) primeWidgetCache([data]);
    };
  }
  return () => {
    subscribers.delete(onChange);
    if (subscribers.size > 0) return;
    savedElsewhere?.close();
    savedElsewhere = null;
  };
}

/**
 * Returns the widget row, from cache when it's already there -- so a prefetched
 * widget renders on the first paint instead of after a round trip.
 */
export function useWidget(id: string | undefined): Widget | null {
  // Map entries are replaced, never mutated, so the snapshot is referentially
  // stable between cache writes.
  const read = () => (id ? (widgets.get(id) ?? null) : null);
  const widget = useSyncExternalStore(subscribeToWidgets, read, read);

  useEffect(() => {
    if (id) void fetchWidget(id);
  }, [id]);

  return widget;
}
