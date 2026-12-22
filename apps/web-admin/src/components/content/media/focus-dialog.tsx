"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { MIDDLE, objectPosition } from "@repo/cms/focus-point";
import { Button } from "@repo/ui";
import { updateCmsAssetFocusAction } from "@/actions/cms/media";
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
import { cn } from "@/lib/utils";
import { FocusPad } from "./focus-pad";

/** Every shape the site crops an image to. */
const CROPS = [
  { name: "Card", className: "aspect-video rounded-md" },
  { name: "Share image", className: "aspect-[1200/630] rounded-md" },
  { name: "Author", className: "aspect-square rounded-full" },
];

/** Pick the part of an image that stays in view when it is cropped. */
export function FocusDialog({ item, onClose }: { item: CmsMediaItem; onClose: (saved: boolean) => void }) {
  const uid = useId();
  const [focus, setFocus] = useState(item.focus);
  const [pending, start] = useActionTransition();
  const middle = focus.x === MIDDLE.x && focus.y === MIDDLE.y;

  const save = () =>
    start(async () => {
      const result = await updateCmsAssetFocusAction({ id: item.id, ...focus });
      if (result.error) return void toast.error(result.error);
      toast.success("Focus point saved.");
      onClose(true);
    });

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose(false)}>
      <ResponsiveDialogContent className="sm:max-w-xl">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Focus point</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            The part that stays in view when the image is cropped. It counts in every post, live ones too.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        <div className="space-y-4">
          <FocusPad src={item.url} focus={focus} onChange={setFocus} describedBy={`${uid}-help`} />
          <p id={`${uid}-help`} className="text-sm text-muted-foreground">
            Click or drag on the image<span className="max-md:hidden">, or use the arrow keys. Hold Shift for bigger steps</span>.
          </p>
          <ul className="flex items-end gap-3" aria-label="How it is cropped">
            {CROPS.map(({ name, className }) => (
              <li key={name} className="space-y-1 text-xs text-muted-foreground">
                {/* eslint-disable-next-line @next/next/no-img-element -- the same file as above */}
                <img
                  src={item.url}
                  alt=""
                  style={{ objectPosition: objectPosition(focus) }}
                  className={cn("h-16 border bg-muted object-cover sm:h-20", className)}
                />
                <p>{name}</p>
              </li>
            ))}
          </ul>
        </div>

        <ResponsiveDialogFooter>
          <Button variant="ghost" className="sm:mr-auto" onClick={() => setFocus({ ...MIDDLE })} disabled={pending || middle}>
            Back to the middle
          </Button>
          <Button variant="ghost" onClick={() => onClose(false)} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={save} disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
