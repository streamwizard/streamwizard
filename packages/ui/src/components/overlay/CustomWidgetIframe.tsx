"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { subscribeToWsRoomWith, wsStatusFromMessage, type WsRoomOptions, type WsRoomStatus } from "./lib/ws-store";
import { useIrlGeoContext } from "./hooks/use-irl-geo-context";
import { useEditorAudioMuted } from "./hooks/use-editor-audio";
import { useOverlayWsUrl } from "./hooks/use-overlay-ws-url";
import { widgetSessionFor } from "./lib/widget-session";

export interface CustomWidgetIframeHandle {
  postMessage: (msg: unknown) => void;
}

/** A log line the widget's own code produced inside the sandbox. */
export interface WidgetLogEntry {
  level: "log" | "info" | "warn" | "error";
  text: string;
  ts: number;
}

/**
 * Editor-only values a document built with `editor: true` reads before the
 * real store. `widgetState` undefined means "read the real one"; a `userState`
 * value of null means the key was deleted in the editor.
 */
export interface EditorWidgetState {
  widgetState?: Record<string, unknown>;
  userState: Record<string, unknown>;
}

/** A write the widget made in the editor. It never reached the real store. */
export type EditorStateWrite =
  | { scope: "widget"; value: Record<string, unknown> }
  | { scope: "user"; key: string; value: unknown };

export interface CustomWidgetIframeProps {
  srcdoc: string;
  fieldData: Record<string, unknown>;
  userId?: string;
  /**
   * The scene's subscriber token. It stays in this component: it joins the
   * scene's room, and the widget's own token is derived from it. The widget's
   * script never gets it.
   */
  subscriberToken?: string;
  /** The scene the widget sits in. Without it the widget gets no token of its own. */
  sceneId?: string;
  /**
   * Auth for callers whose credential isn't a scene subscriber token (the widget
   * editor uses the signed-in user's Supabase JWT). Takes precedence over
   * `subscriberToken`. Memoize it — identity changes reconnect the socket.
   */
  wsRoom?: WsRoomOptions;
  onWsStatus?: (status: WsRoomStatus) => void;
  onLog?: (entry: WidgetLogEntry) => void;
  /**
   * Fires after `fieldData` is pushed into a loaded document. `handled` is
   * false when the widget never listens for 'onFieldsUpdate', which means the
   * new values are only on screen after a reload.
   */
  onFieldDataApplied?: (handled: boolean) => void;
  /**
   * Bump to reload the document even though `srcdoc` is unchanged -- a field
   * only the widget's script reads produces a byte-identical document.
   */
  reloadToken?: number;
  overlayItemId?: string;
  /** Pushed in before 'onWidgetLoad' and again whenever it changes. Editor documents only. */
  editorState?: EditorWidgetState;
  onEditorStateWrite?: (write: EditorStateWrite) => void;
  style?: React.CSSProperties;
  className?: string;
  title?: string;
  /** -1 on the editor canvas: a focusable preview would swallow every shortcut. */
  tabIndex?: number;
}

export const CustomWidgetIframe = forwardRef<CustomWidgetIframeHandle, CustomWidgetIframeProps>(
  function CustomWidgetIframe({ srcdoc, fieldData, userId = "", subscriberToken, sceneId, wsRoom, onWsStatus, onLog, onFieldDataApplied, reloadToken, overlayItemId, editorState, onEditorStateWrite, style, className, title = "custom widget", tabIndex }, ref) {
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const fieldDataRef = useRef(fieldData);
    fieldDataRef.current = fieldData;
    const onFieldDataAppliedRef = useRef(onFieldDataApplied);
    onFieldDataAppliedRef.current = onFieldDataApplied;
    // Pushing before the document exists would be dropped; the load handshake
    // carries the first delivery.
    const loadedRef = useRef(false);
    // Held in refs so a caller passing inline callbacks doesn't resubscribe every render.
    const onWsStatusRef = useRef(onWsStatus);
    onWsStatusRef.current = onWsStatus;
    const onLogRef = useRef(onLog);
    onLogRef.current = onLog;
    // Only acted on by a document built with `editor: true`; anywhere else
    // nobody listens for it, and a live overlay always reads false anyway.
    const editorMuted = useEditorAudioMuted();
    const editorMutedRef = useRef(editorMuted);
    editorMutedRef.current = editorMuted;
    const editorStateRef = useRef(editorState);
    editorStateRef.current = editorState;
    const onEditorStateWriteRef = useRef(onEditorStateWrite);
    onEditorStateWriteRef.current = onEditorStateWrite;

    useImperativeHandle(ref, () => ({
      postMessage: (msg) => iframeRef.current?.contentWindow?.postMessage(msg, "*"),
    }), []);

    // Forward console output and uncaught errors from inside the sandbox.
    useEffect(() => {
      if (!onLog) return;
      function handle(e: MessageEvent) {
        if (e.source !== iframeRef.current?.contentWindow) return;
        const data = e.data as { type?: string; level?: string; text?: string };
        if (data?.type !== "swLog") return;
        onLogRef.current?.({
          level: (data.level as WidgetLogEntry["level"]) ?? "log",
          text: String(data.text ?? ""),
          ts: Date.now(),
        });
      }
      window.addEventListener("message", handle);
      return () => window.removeEventListener("message", handle);
    }, [onLog]);

    useEffect(() => {
      const iframe = iframeRef.current;
      if (!iframe || !srcdoc) return;

      // Set when this document is replaced, so a load that was still working
      // out its token doesn't post into the next one.
      let replaced = false;
      const sendLoad = async () => {
        const session = await widgetSessionFor({ subscriberToken, sceneId, overlayItemId });
        if (replaced) return;
        loadedRef.current = true;
        // Ahead of 'onWidgetLoad', so a widget reading its state on load sees it.
        if (editorStateRef.current) {
          iframeRef.current?.contentWindow?.postMessage({ type: "swEditorState", ...editorStateRef.current }, "*");
        }
        iframeRef.current?.contentWindow?.postMessage(
          {
            type: "onWidgetLoad",
            payload: {
              fieldData: fieldDataRef.current,
              channel: { user_id: userId },
              session,
            },
          },
          "*"
        );
        if (editorMutedRef.current) {
          iframeRef.current?.contentWindow?.postMessage({ type: "swSetMuted", muted: true }, "*");
        }
      };

      // Attach listener before setting srcdoc so the load event is never missed.
      // The browser fires load as an async task, so this is always in time.
      loadedRef.current = false;
      iframe.addEventListener("load", sendLoad, { once: true });
      iframe.srcdoc = srcdoc;

      return () => {
        replaced = true;
        iframe.removeEventListener("load", sendLoad);
      };
    // userId is intentionally excluded — it doesn't change the document, only the payload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [srcdoc, reloadToken]);

    // Settings changed under a document that is already running. Widgets that
    // listen for it update in place; the reply says whether this one did.
    useEffect(() => {
      if (!loadedRef.current) return;
      iframeRef.current?.contentWindow?.postMessage({ type: "swFieldData", fieldData }, "*");
    }, [fieldData]);

    useEffect(() => {
      if (!loadedRef.current) return;
      iframeRef.current?.contentWindow?.postMessage({ type: "swSetMuted", muted: editorMuted }, "*");
    }, [editorMuted]);

    useEffect(() => {
      if (!loadedRef.current || !editorState) return;
      iframeRef.current?.contentWindow?.postMessage({ type: "swEditorState", ...editorState }, "*");
    }, [editorState]);

    useEffect(() => {
      function handle(e: MessageEvent) {
        if (e.source !== iframeRef.current?.contentWindow) return;
        const data = e.data as { type?: string; scope?: string; key?: unknown; value?: unknown };
        if (data?.type !== "swStateWrite") return;
        if (data.scope === "widget" && typeof data.value === "object" && data.value !== null && !Array.isArray(data.value)) {
          onEditorStateWriteRef.current?.({ scope: "widget", value: data.value as Record<string, unknown> });
        } else if (data.scope === "user" && typeof data.key === "string") {
          onEditorStateWriteRef.current?.({ scope: "user", key: data.key, value: data.value ?? null });
        }
      }
      window.addEventListener("message", handle);
      return () => window.removeEventListener("message", handle);
    }, []);

    useEffect(() => {
      function handle(e: MessageEvent) {
        if (e.source !== iframeRef.current?.contentWindow) return;
        const data = e.data as { type?: string; handled?: boolean };
        if (data?.type !== "swFieldDataApplied") return;
        onFieldDataAppliedRef.current?.(data.handled === true);
      }
      window.addEventListener("message", handle);
      return () => window.removeEventListener("message", handle);
    }, []);

    // In phone mode the page publishes its own GPS to ws-server, and the server
    // broadcasts to every socket in the room -- including this page. Without a
    // guard each fix reaches the widget twice (context now, WS echo ~100ms
    // later), and out-of-phase duplicates double-count distance in widgets that
    // integrate over fixes. Tracked in a ref so the WS subscription doesn't
    // reconnect when geo context updates.
    //
    // The guard arms only once a real local fix exists (`!= null`, not
    // provider-mounted). A GPS overlay opened where geolocation never fires
    // (OBS browser source, desktop tab with permission denied) mounts the
    // provider with geo forever null -- gating on the provider alone would
    // drop the phone's WS-relayed fixes there and blank the widget. Until
    // the first local fix the WS frames pass through; the widget's own
    // stale-timestamp guard eats any brief overlap.
    const contextGeo = useIrlGeoContext();
    const contextGeoActiveRef = useRef(false);
    contextGeoActiveRef.current = contextGeo != null;

    const wsUrl = useOverlayWsUrl();
    useEffect(() => {
      if (!wsUrl) return;
      const opts: WsRoomOptions | null =
        wsRoom ??
        (subscriberToken
          ? { roomKey: subscriberToken, wsUrl, getToken: () => subscriberToken }
          : null);
      if (!opts) {
        onWsStatusRef.current?.("disconnected");
        return;
      }
      return subscribeToWsRoomWith(opts, (raw) => {
        const status = wsStatusFromMessage(raw);
        if (status) {
          onWsStatusRef.current?.(status);
          return;
        }
        const msg = raw as { type?: string; payload?: unknown };
        if (!msg.type || msg.type.startsWith("ws:")) return;
        // Geo comes from local context on this page; drop the server echo.
        if (msg.type === "streamwizard.geo" && contextGeoActiveRef.current) return;
        iframeRef.current?.contentWindow?.postMessage(
          { type: "onEventReceived", payload: { listener: msg.type, event: msg.payload } },
          "*"
        );
      });
    }, [subscriberToken, wsUrl, wsRoom]);

    // In phone mode, forward local GPS into the iframe using the same event
    // format as WS events so widget authors don't need separate handling. That
    // means the {status, payload} envelope ws-server broadcasts, not a bare
    // GeoPayload -- null here is "provider mounted, no fix yet", which reads
    // the same as the publisher being gone.
    useEffect(() => {
      if (contextGeo === undefined) return; // OBS mode — WS handles geo
      const event = contextGeo
        ? { status: "connected", payload: contextGeo }
        : { status: "offline" };
      iframeRef.current?.contentWindow?.postMessage(
        { type: "onEventReceived", payload: { listener: "streamwizard.geo", event } },
        "*"
      );
    }, [contextGeo]);

    return (
      <iframe
        ref={iframeRef}
        sandbox="allow-scripts"
        style={{ border: "none", background: "transparent", colorScheme: "normal", ...style }}
        className={className}
        title={title}
        tabIndex={tabIndex}
      />
    );
  }
);
