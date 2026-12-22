"use client";

import { useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, X } from "lucide-react";
import { Button, ToggleGroup, ToggleGroupItem } from "@repo/ui";
import { frameAfterSave, previewSrc, type PreviewFrame, type PreviewView } from "@/lib/cms/editor/preview-link";
import type { PreviewSize } from "@/lib/cms/editor/preview-size";
import { createEditorPreviewLinkAction, extendEditorPreviewLinkAction } from "@/actions/cms/preview";
import { SizedFrame } from "@/components/content/editor/preview/sized-frame";
import { SizeSwitch } from "@/components/content/editor/preview/size-switch";
import { guardRequest } from "@/lib/actions/guard-request";

// The saved draft as the site shows it, next to the editor. It reloads after
// every save (the preview page keeps its scroll position), and keeps extending
// its own one-hour preview link while it is open.

const CHECK_LINK_EVERY_MS = 60 * 1000;
const LINK_WORKS_MS = 60 * 60 * 1000;

export function PreviewPane({
  contentId,
  flush,
  reloadKey,
  onClose,
}: {
  contentId: string;
  flush: () => Promise<boolean>;
  /** Changes after every save. */
  reloadKey: number;
  onClose: () => void;
}) {
  const [frame, setFrame] = useState<PreviewFrame | null>(null);
  const [view, setView] = useState<PreviewView>("page");
  const [size, setSize] = useState<PreviewSize>("fit");
  const [error, setError] = useState<string | null>(null);
  const [renewals, setRenewals] = useState(0);
  const latest = useRef<PreviewFrame | null>(null);

  useEffect(() => {
    const show = (next: PreviewFrame) => {
      latest.current = next;
      setFrame(next);
    };
    // The old page stays on screen until there's a link that still works.
    const reloaded = frameAfterSave(latest.current, reloadKey, Date.now());
    if (reloaded) return show(reloaded);
    // A link that still works stays on screen; the check below tries again in a minute.
    const fail = (message: string) => {
      if (!latest.current || Date.now() - latest.current.at >= LINK_WORKS_MS) setError(message);
    };
    let cancelled = false;
    void (async () => {
      await flush();
      // Closed, or the save above made this run again.
      if (cancelled) return;
      const result = await guardRequest(() => createEditorPreviewLinkAction(contentId));
      if (cancelled) return;
      if (!result) return fail("Couldn't load the preview.");
      if (result.error || !result.url || !result.id) return fail(result.error ?? "Couldn't make a preview link.");
      setError(null);
      show({ url: result.url, linkId: result.id, at: Date.now(), save: reloadKey });
    })();
    return () => {
      cancelled = true;
    };
  }, [contentId, flush, reloadKey, renewals]);

  // Without a save the link runs out too, and "New tab" uses the same one. A
  // hidden tab doesn't extend it: the link may end, and a new one comes on return.
  useEffect(() => {
    if (!frame) return;
    let busy = false;
    let done = false;
    const extendWhenOld = async () => {
      if (busy || document.hidden || frameAfterSave(frame, frame.save, Date.now())) return;
      busy = true;
      // No answer: the link still works for now, so the next check asks again
      // without a word. If it does run out, making a new one says what's wrong.
      const result = await extendEditorPreviewLinkAction(contentId, frame.linkId).catch(() => null);
      busy = false;
      if (done || !result || result.error) return;
      if (!result.extended) {
        latest.current = null;
        return setRenewals((count) => count + 1);
      }
      const extended = { ...frame, at: Date.now() };
      latest.current = extended;
      setFrame(extended);
    };
    const check = () => void extendWhenOld();
    const timer = setInterval(check, CHECK_LINK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      done = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [contentId, frame]);

  return (
    <section aria-label="Preview" className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={view}
            // Pressing the one that's on would turn both off.
            onValueChange={(next) => next && setView(next as PreviewView)}
            aria-label="What to preview"
          >
            <ToggleGroupItem value="page" className="h-11 md:h-8">
              Page
            </ToggleGroupItem>
            <ToggleGroupItem value="sharing" className="h-11 md:h-8">
              Sharing
            </ToggleGroupItem>
          </ToggleGroup>
          <SizeSwitch size={size} onChange={setSize} />
        </div>
        <div className="flex items-center gap-1">
          {frame && (
            <Button variant="ghost" size="sm" className="h-11 md:h-8" asChild>
              <a href={previewSrc(frame, view)} target="_blank" rel="noopener noreferrer">
                <ExternalLink aria-hidden />
                New tab
              </a>
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="size-11 md:size-8"
            aria-label="Close the preview"
            onClick={onClose}
          >
            <X />
          </Button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="rounded-lg border border-destructive/50 p-4 text-sm">
          {error}
        </p>
      ) : frame ? (
        <SizedFrame
          // Each save loads the page again with the saved draft. Extending the
          // link leaves the page as it is.
          load={`${frame.linkId}:${frame.save}:${view}`}
          size={size}
          src={previewSrc(frame, view)}
          title="Draft preview"
          allow="fullscreen"
          sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        />
      ) : (
        <div className="flex flex-1 items-center justify-center gap-2 rounded-lg border text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Saving and loading the preview…
        </div>
      )}
    </section>
  );
}
