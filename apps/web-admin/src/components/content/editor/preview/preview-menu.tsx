"use client";

import { memo, useState } from "react";
import { Copy, Eye, Link2 } from "lucide-react";
import { toast } from "sonner";
import { PREVIEW_DURATIONS_HOURS, PREVIEW_LABEL_MAX } from "@repo/cms";
import { Button, Input, NativeSelect, NativeSelectOption } from "@repo/ui";
import {
  createEditorPreviewLinkAction,
  createPreviewLinkAction,
  listPreviewLinksAction,
  revokeAllPreviewLinksAction,
  revokePreviewLinkAction,
} from "@/actions/cms/preview";
import type { CmsPreviewLink } from "@/types/cms";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { SharedLinks } from "@/components/content/editor/preview/shared-links";
import { useActionTransition } from "@/hooks/use-action-transition";
import { guardRequest } from "@/lib/actions/guard-request";
import { linkToSavedDraft } from "@/lib/cms/editor/preview-link";

const DURATION_LABELS: Record<(typeof PREVIEW_DURATIONS_HOURS)[number], string> = {
  1: "1 hour",
  24: "24 hours",
  168: "7 days",
};

interface PreviewMenuProps {
  contentId: string;
  /** On the site right now. */
  live: boolean;
  /** Saves pending edits first, so the preview shows what's on screen. Resolves to false when that failed. */
  flush: () => Promise<boolean>;
  /** Nothing can be saved now, so what is saved is all there is to preview. */
  readOnly: boolean;
  canShare: boolean;
}

/** Preview (opens the draft on the site for an hour) and Share (a link for someone else). */
export const PreviewMenu = memo(function PreviewMenu({
  contentId,
  live,
  flush,
  readOnly,
  canShare,
}: PreviewMenuProps) {
  const [shareOpen, setShareOpen] = useState(false);
  const [links, setLinks] = useState<CmsPreviewLink[]>([]);
  const [hours, setHours] = useState<number>(24);
  const [label, setLabel] = useState("");
  const [fresh, setFresh] = useState<{ id: string; url: string } | null>(null);
  const [pending, start] = useActionTransition();

  const preview = () => {
    // Opened now, filled in later: a window opened after an await counts as a popup.
    const tab = window.open("", "_blank");
    start(async () => {
      if (!readOnly && !(await flush())) {
        tab?.close();
        return void toast.error("Save first: the preview shows the saved draft.");
      }
      const result = await guardRequest(() => createEditorPreviewLinkAction(contentId));
      if (!result) return tab?.close();
      if (result.error || !result.url) {
        tab?.close();
        return void toast.error(result.error ?? "Couldn't make a preview link.");
      }
      if (tab) {
        tab.opener = null;
        tab.location.href = result.url;
      } else {
        window.open(result.url, "_blank", "noopener");
      }
    });
  };

  const openShare = () => {
    setFresh(null);
    setShareOpen(true);
    start(async () => {
      const result = await listPreviewLinksAction(contentId);
      if (result.error) return void toast.error(result.error);
      setLinks(result.links);
    });
  };

  const create = () =>
    start(async () => {
      const result = await linkToSavedDraft(flush, () => createPreviewLinkAction(contentId, hours, label));
      if (result.error || !result.url || !result.link)
        return void toast.error(result.error ?? "Couldn't make a preview link.");
      const made = result.link;
      setFresh({ id: made.id, url: result.url });
      setLinks((current) => [made, ...current]);
      setLabel("");
      await navigator.clipboard.writeText(result.url).then(
        () => toast.success("Link copied."),
        () => undefined,
      );
    });

  const revoke = (id: string) =>
    start(async () => {
      const result = await revokePreviewLinkAction(contentId, id);
      if (result.error) return void toast.error(result.error);
      setLinks((current) => current.filter((link) => link.id !== id));
      if (fresh?.id === id) setFresh(null);
      toast.success("Link turned off.");
    });

  const revokeAll = () =>
    start(async () => {
      const result = await revokeAllPreviewLinksAction(contentId);
      if (result.error) return void toast.error(result.error);
      setLinks([]);
      setFresh(null);
      toast.success("All links turned off.");
    });

  return (
    <>
      <Button variant="outline" className="h-11 md:h-9" onClick={preview} disabled={pending}>
        <Eye aria-hidden />
        Preview
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="size-11 md:size-9"
        onClick={openShare}
        disabled={!canShare}
        aria-label="Share a preview link"
      >
        <Link2 />
      </Button>

      <ResponsiveDialog open={shareOpen} onOpenChange={setShareOpen}>
        <ResponsiveDialogContent className="sm:max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Share a preview</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              Anyone with the link sees the saved draft, without an account. It shows the newest save, not a frozen
              copy.{live && " It keeps showing new drafts after you publish, until it expires."}
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>

          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!pending) create();
            }}
          >
            <label className="grid min-w-48 flex-1 gap-1.5 text-sm">
              <span className="font-medium">
                What&apos;s it for? <span className="font-normal text-muted-foreground">(optional)</span>
              </span>
              <Input
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="Review by Sam"
                maxLength={PREVIEW_LABEL_MAX}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              <span className="font-medium">Works for</span>
              <NativeSelect
                value={String(hours)}
                onChange={(event) => setHours(Number(event.target.value))}
                className="w-36"
              >
                {PREVIEW_DURATIONS_HOURS.map((option) => (
                  <NativeSelectOption key={option} value={String(option)}>
                    {DURATION_LABELS[option]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
            <Button type="submit" disabled={pending}>
              Make link
            </Button>
          </form>

          {fresh && (
            <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-2 text-xs">
              <code className="min-w-0 flex-1 truncate">{fresh.url}</code>
              <Button
                variant="ghost"
                size="icon"
                className="size-9 shrink-0"
                aria-label="Copy link"
                onClick={() => navigator.clipboard.writeText(fresh.url).then(() => toast.success("Link copied."))}
              >
                <Copy />
              </Button>
            </div>
          )}
          {fresh && <p className="text-xs text-muted-foreground">Copy it now: it can&apos;t be shown again.</p>}

          <SharedLinks links={links} pending={pending} onTurnOff={revoke} onTurnOffAll={revokeAll} />

          <ResponsiveDialogFooter>
            <Button variant="ghost" onClick={() => setShareOpen(false)}>
              Done
            </Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
});
