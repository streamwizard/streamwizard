"use client";

import { useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, X } from "lucide-react";
import { Button } from "@repo/ui";
import { frameAfterSave, type PreviewFrame } from "@/lib/cms/editor/preview-link";
import { createPreviewLinkAction } from "@/actions/cms/preview";
import { guardRequest } from "@/lib/actions/guard-request";

// The saved draft as the site shows it, next to the editor. It reloads after
// every save (the preview page keeps its scroll position), and renews its own
// one-hour preview link before the old one runs out.

const CHECK_LINK_EVERY_MS = 60 * 1000;
const LINK_HOURS = 1;
const LINK_WORKS_MS = LINK_HOURS * 60 * 60 * 1000;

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
      const result = await guardRequest(() => createPreviewLinkAction(contentId, LINK_HOURS));
      if (cancelled) return;
      if (!result) return fail("Couldn't load the preview.");
      if (result.error || !result.url) return fail(result.error ?? "Couldn't make a preview link.");
      setError(null);
      show({ url: result.url, at: Date.now(), save: reloadKey });
    })();
    return () => {
      cancelled = true;
    };
  }, [contentId, flush, reloadKey, renewals]);

  // Without a save the link runs out too, and "New tab" uses the same one. Asks
  // again every minute until there is a new frame.
  useEffect(() => {
    if (!frame) return;
    const renewWhenOld = () => {
      if (document.hidden || frameAfterSave(frame, frame.save, Date.now())) return;
      setRenewals((count) => count + 1);
    };
    const timer = setInterval(renewWhenOld, CHECK_LINK_EVERY_MS);
    document.addEventListener("visibilitychange", renewWhenOld);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", renewWhenOld);
    };
  }, [frame]);

  return (
    <section aria-label="Preview" className="flex h-full flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Preview</p>
        <div className="flex items-center gap-1">
          {frame && (
            <Button variant="ghost" size="sm" className="h-11 md:h-8" asChild>
              <a href={frame.url} target="_blank" rel="noopener noreferrer">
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
        <iframe
          // A new key after each save loads the page again with the saved draft.
          key={`${frame.at}:${frame.save}`}
          src={frame.url}
          title="Draft preview"
          allow="fullscreen"
          sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          className="min-h-0 w-full flex-1 rounded-lg border bg-background"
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
