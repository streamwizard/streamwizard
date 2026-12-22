"use client";

import { Button } from "@repo/ui";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { usageState, type ImageUse } from "@/lib/cms/media/usage";

/** Every post and author with the image. Each opens in its own tab, so the library stays where it is. */
export function ImageUses({ uses }: { uses: readonly ImageUse[] }) {
  return (
    <ul className="max-h-[50vh] space-y-3 overflow-y-auto text-sm">
      {uses.map((use) => (
        <li key={use.id}>
          <a href={use.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
            {use.title}
          </a>{" "}
          <span className="text-xs text-muted-foreground">{use.what}</span>
          <p className="text-xs text-muted-foreground">{use.where}</p>
        </li>
      ))}
    </ul>
  );
}

interface ImageUsesDialogProps {
  item: CmsMediaItem & { uses: readonly ImageUse[] };
  onClose: () => void;
}

/** Where an image is used. */
export function ImageUsesDialog({ item, onClose }: ImageUsesDialogProps) {
  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-lg">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Where it&apos;s used</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {usageState(item.uses) === "versions"
              ? `Only old versions have ${item.fileName}. No post shows it now.`
              : item.fileName}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ImageUses uses={item.uses} />
        <ResponsiveDialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
