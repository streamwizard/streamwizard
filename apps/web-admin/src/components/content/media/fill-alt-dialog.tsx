"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { needsAltText } from "@repo/cms";
import { Button, useIsMac } from "@repo/ui";
import { listImagesWithoutAltAction, updateCmsAssetAction } from "@/actions/cms/media";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { describeShortcut, isShortcut } from "@/lib/cms/shortcuts";
import { AltFields, type AltValue } from "./alt-fields";

const EMPTY: AltValue = { alt: "", decorative: false };

/** The images without alt text, one after the other, newest first. */
export function FillAltDialog({ onClose }: { onClose: () => void }) {
  /** What is left of the images that were read. Null while there is nothing read. */
  const [queue, setQueue] = useState<CmsMediaItem[] | null>(null);
  /** How many need one, the ones they skipped left out. */
  const [left, setLeft] = useState(0);
  const [skipped, setSkipped] = useState(0);
  const [value, setValue] = useState(EMPTY);
  const [pending, start] = useActionTransition();
  const keys = describeShortcut("submit", useIsMac());
  const seen = useRef(new Set<string>());

  const load = useCallback(
    (skip: number) =>
      start(async () => {
        const { error, items, total } = await listImagesWithoutAltAction({ skip });
        if (error) return void toast.error(error);
        const fresh = items.filter((item) => !seen.current.has(item.id));
        setQueue(fresh);
        setLeft(fresh.length ? Math.max(total - skip, fresh.length) : 0);
      }),
    [start],
  );
  useEffect(() => load(0), [load]);

  const item = queue?.[0];

  const goOn = (rest: CmsMediaItem[], skip: number) => {
    setValue(EMPTY);
    setLeft((count) => count - 1);
    setSkipped(skip);
    setQueue(rest.length > 0 ? rest : null);
    // One page is done: the next one starts after the images they skipped.
    if (rest.length === 0) load(skip);
  };

  const skip = () => {
    if (!item || !queue) return;
    seen.current.add(item.id);
    goOn(queue.slice(1), skipped + 1);
  };

  const save = () => {
    if (!item || !queue || pending || needsAltText(value)) return;
    start(async () => {
      const result = await updateCmsAssetAction(item.id, value);
      if (result.error) return void toast.error(result.error);
      seen.current.add(item.id);
      goOn(queue.slice(1), skipped);
    });
  };

  const loading = !item && pending;

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-lg">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Images without alt text</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Say what each one shows, for people using a screen reader. Skip the word “image”.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        <p role="status" className="text-sm text-muted-foreground tabular-nums">
          {item
            ? `${left} to go`
            : loading
              ? "Loading…"
              : queue === null
                ? "The images didn't load."
                : skipped > 0
                  ? `That's all of them. You skipped ${skipped}.`
                  : "Every image has alt text."}
        </p>

        {item && (
          // A new one for each image, so the field is empty and has the focus again.
          <form
            key={item.id}
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
            onKeyDown={(event) => {
              if (isShortcut(event, "submit")) save();
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- big enough to describe, in an internal tool */}
            <img src={item.url} alt="" className="max-h-[40dvh] w-full rounded-md border bg-muted object-contain" />
            <AltFields value={value} onChange={setValue} label={`Alt text of ${item.fileName}`} autoFocus />
            <ResponsiveDialogFooter>
              <Button type="button" variant="ghost" className="sm:mr-auto" onClick={onClose}>
                Stop here
              </Button>
              <Button type="button" variant="outline" onClick={skip} disabled={pending}>
                Skip
              </Button>
              <Button
                type="submit"
                disabled={pending || needsAltText(value)}
                title={keys.text}
                // Read out instead of the title, which has symbols on a Mac.
                aria-description={keys.spoken}
              >
                {pending ? "Saving…" : "Save and next"}
              </Button>
            </ResponsiveDialogFooter>
          </form>
        )}

        {!item && !loading && (
          <ResponsiveDialogFooter>
            {queue === null && (
              <Button variant="outline" onClick={() => load(skipped)}>
                Try again
              </Button>
            )}
            <Button onClick={onClose}>Done</Button>
          </ResponsiveDialogFooter>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
