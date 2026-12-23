"use client";

import { useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, X } from "lucide-react";
import { Button, ToggleGroup, ToggleGroupItem } from "@repo/ui";
import { linkStillOpens, linkWorks, previewSrc, type PreviewFrame } from "@/lib/cms/editor/preview-link";
import type { PreviewSize } from "@/lib/cms/editor/preview-size";
import { previewStatus } from "@/lib/cms/editor/preview-sync";
import { createEditorPreviewLinkAction, extendEditorPreviewLinkAction } from "@/actions/cms/preview";
import { SizedFrame } from "@/components/content/editor/preview/sized-frame";
import { SizeSwitch } from "@/components/content/editor/preview/size-switch";
import type { AutosaveStatus } from "@/hooks/use-autosave";
import { usePreviewSync } from "@/hooks/use-preview-sync";
import { usePreviewPlaces } from "@/components/content/editor/preview/use-preview-places";
import { guardRequest } from "@/lib/actions/guard-request";

// The saved draft as the site shows it, next to the editor. After every save
// the page in it gets the new draft in place, or loads again when it can't
// (lib/cms/editor/preview-sync.ts). A click in it goes to that place in the
// editor, and it shows where the cursor is. The pane keeps extending its own one-hour
// preview link while it is open.

const CHECK_LINK_EVERY_MS = 60 * 1000;

export function PreviewPane({
  contentId,
  flush,
  version,
  saving,
  live,
  onClose,
}: {
  contentId: string;
  flush: () => Promise<boolean>;
  /** The lock_version the editor holds: its last save, or its last publish. */
  version: number;
  saving: AutosaveStatus;
  /** Readers see an older version than the draft, so there's something to compare it with. */
  live: boolean;
  onClose: () => void;
}) {
  const [frame, setFrame] = useState<PreviewFrame | null>(null);
  const [size, setSize] = useState<PreviewSize>("fit");
  const [error, setError] = useState<string | null>(null);
  const latest = useRef<PreviewFrame | null>(null);
  const { sync, tell, frame: frameRef, origin } = usePreviewSync(version, frame && frame.url);
  usePreviewPlaces(frameRef, origin);
  const { renewals, view } = sync;
  const canCompare = live && sync.hasLive;
  // Without a link there is nothing on screen to say anything about.
  const status = error ? null : previewStatus(sync, saving);

  useEffect(() => {
    const held = latest.current;
    if (held?.renewal === renewals && linkWorks(held, Date.now())) return tell({ type: "saved", version });
    // The old page stays on screen until there's a link that still works.
    let cancelled = false;
    const fail = (message: string) => {
      if (held?.renewal !== renewals || !linkStillOpens(held, Date.now())) return setError(message);
      tell({ type: "saved", version });
    };
    void (async () => {
      await flush();
      // Closed, or the save above made this run again.
      if (cancelled) return;
      const result = await guardRequest(() => createEditorPreviewLinkAction(contentId));
      if (cancelled) return;
      if (!result) return fail("Couldn't load the preview.");
      if (result.error || !result.url || !result.id) return fail(result.error ?? "Couldn't make a preview link.");
      setError(null);
      const next = { url: result.url, linkId: result.id, at: Date.now(), renewal: renewals };
      latest.current = next;
      setFrame(next);
      tell({ type: "linked", version });
    })();
    return () => {
      cancelled = true;
    };
  }, [contentId, flush, version, renewals, tell]);

  // Published, or taken off the site: the draft is all there is to show.
  useEffect(() => {
    if (view === "live" && !canCompare) tell({ type: "view", view: "page" });
  }, [view, canCompare, tell]);

  // Without a save the link runs out too, and "New tab" uses the same one. A
  // hidden tab doesn't extend it: the link may end, and a new one comes on return.
  useEffect(() => {
    if (!frame) return;
    let busy = false;
    let done = false;
    const extendWhenOld = async () => {
      if (busy || document.hidden || linkWorks(frame, Date.now())) return;
      busy = true;
      // No answer: the link still works for now, so the next check asks again
      // without a word. If it does run out, making a new one says what's wrong.
      const result = await extendEditorPreviewLinkAction(contentId, frame.linkId).catch(() => null);
      busy = false;
      if (done || !result || result.error) return;
      if (!result.extended) return tell({ type: "ended" });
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
  }, [contentId, frame, tell]);

  return (
    <section aria-label="Preview" className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={view === "sharing" ? "sharing" : "page"}
            // Pressing the one that's on would turn both off.
            onValueChange={(next) => next && tell({ type: "view", view: next === "sharing" ? "sharing" : "page" })}
            aria-label="What to preview"
          >
            <ToggleGroupItem value="page" className="h-11 md:h-8">
              Page
            </ToggleGroupItem>
            <ToggleGroupItem value="sharing" className="h-11 md:h-8">
              Sharing
            </ToggleGroupItem>
          </ToggleGroup>
          {canCompare && view !== "sharing" && (
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={view}
              onValueChange={(next) => next && tell({ type: "view", view: next === "live" ? "live" : "page" })}
              aria-label="Which version to preview"
            >
              <ToggleGroupItem value="page" className="h-11 md:h-8">
                Draft
              </ToggleGroupItem>
              <ToggleGroupItem value="live" className="h-11 md:h-8">
                Live
              </ToggleGroupItem>
            </ToggleGroup>
          )}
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
      <div className="flex min-h-5 flex-wrap items-center text-xs text-muted-foreground">
        {/* Only what's wrong is read out: the rest changes with every pause in typing. */}
        <p role="status">{status?.problem && status.text}</p>
        {status && !status.problem && <p>{status.text}</p>}
        {(error || status?.canRetry) && (
          <Button
            variant="link"
            size="sm"
            className="ml-3 h-11 px-0 text-xs md:h-5"
            onClick={() => tell({ type: error ? "ended" : "reload" })}
          >
            Try again
          </Button>
        )}
      </div>
      {error ? (
        <p role="alert" className="rounded-lg border border-destructive/50 p-4 text-sm">
          {error}
        </p>
      ) : frame ? (
        <SizedFrame
          ref={frameRef}
          load={sync.loads}
          size={size}
          src={previewSrc(frame, view)}
          title={view === "live" ? "Live version" : "Draft preview"}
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
