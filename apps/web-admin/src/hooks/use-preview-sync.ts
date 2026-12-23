import { useEffect, useReducer, useRef } from "react";
import { previewMessageSchema, readMessage, type EditorMessage } from "@repo/schemas/cms-preview-messages";
import { previewSync, startPreview } from "@/lib/cms/editor/preview-sync";

/** How long to wait for a page to say what it shows, before trying something else. */
const WAIT_MS = { loading: 20_000, refreshing: 10_000 };

const REFRESH: EditorMessage = { kind: "preview:refresh" };

/** The exact origin of the page in the frame, the only one to talk to. Null without one, like for about:blank. */
function originOf(url: string | null): string | null {
  const origin = url && URL.canParse(url) ? new URL(url).origin : null;
  return origin === "null" ? null : origin;
}

/** Talks to the page at `url` in the frame, and keeps track of whether it shows the last save (preview-sync.ts). */
export function usePreviewSync(version: number, url: string | null) {
  const [sync, tell] = useReducer(previewSync, version, startPreview);
  const frame = useRef<HTMLIFrameElement>(null);
  const origin = originOf(url);
  const { asks, loads, phase } = sync;

  useEffect(() => {
    if (!origin) return;
    const listen = (event: MessageEvent) => {
      const message = readMessage(previewMessageSchema, event, { window: frame.current?.contentWindow, origin });
      if (message?.kind === "preview:ready") tell({ type: "ready", live: message.live });
      if (message?.kind === "preview:shown") tell({ type: "shown", shows: message.shows });
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [origin]);

  const asked = useRef(asks);
  useEffect(() => {
    if (asked.current === asks || !origin) return;
    asked.current = asks;
    frame.current?.contentWindow?.postMessage(REFRESH, origin);
  }, [asks, origin]);

  useEffect(() => {
    if (!url || (phase !== "loading" && phase !== "refreshing")) return;
    const timer = setTimeout(() => tell({ type: "timeout" }), WAIT_MS[phase]);
    return () => clearTimeout(timer);
  }, [url, phase, loads, asks]);

  return { sync, tell, frame, origin };
}
