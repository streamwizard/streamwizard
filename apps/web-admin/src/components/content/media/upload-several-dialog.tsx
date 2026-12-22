"use client";

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { Button, Input } from "@repo/ui";
import { findCmsImageAction } from "@/actions/cms/media";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useFileDrop } from "@/hooks/use-file-drop";
import { useLeaveWarning } from "@/hooks/use-leave-warning";
import { requestFailureMessage } from "@/lib/actions/guard-request";
import { CMS_IMAGE_TYPES } from "@/lib/cms/media/media";
import { createUploadQueue, isBusy, type UploadRow as Row } from "@/lib/cms/media/upload-queue";
import { untilStalled } from "@/lib/stall-guard";
import { cn } from "@/lib/utils";
import { fingerprintOf } from "../fingerprint";
import { FormField } from "../form-field";
import { uploadUntilStalled } from "../upload-from-dialog";
import { UploadRow } from "./upload-row";

/** Longer than for one image: server actions go one at a time, so a look in the library waits for the other uploads. */
const LOOKUP_MS = 20_000;

const newQueue = () =>
  createUploadQueue({
    fingerprint: fingerprintOf,
    // Not knowing must never hold up an upload.
    find: (fingerprint, signal) =>
      untilStalled(async () => (await findCmsImageAction({ fingerprint })).asset, { ms: LOOKUP_MS, signal }).catch(
        () => null,
      ),
    upload: (file, options) =>
      uploadUntilStalled(file, { ...options, alt: "", decorative: false, altLater: true, purpose: "content" }),
    explain: requestFailureMessage,
  });

/** "3 of 5 uploaded, 1 failed". */
function summary(rows: readonly Row[]): string {
  const count = (step: Row["state"]["step"]) => rows.filter(({ state }) => state.step === step).length;
  const rest = [
    [count("failed"), "failed"],
    [count("stopped"), "cancelled"],
    [count("kept") + count("known"), "already in the library"],
  ] as const;
  return [`${count("done")} of ${rows.length} uploaded`, ...rest.flatMap(([n, what]) => (n ? `${n} ${what}` : []))].join(
    ", ",
  );
}

interface UploadSeveralDialogProps {
  onClose: () => void;
  /** Writes the alt texts these images don't have yet. */
  onFillAlt: () => void;
}

/** Upload several files at once. Their alt text comes after. */
export function UploadSeveralDialog({ onClose, onFillAlt }: UploadSeveralDialogProps) {
  const uid = useId();
  const [queue] = useState(newQueue);
  const rows = useSyncExternalStore(queue.subscribe, queue.rows, queue.rows);
  const busy = rows.some(isBusy);
  const over = useFileDrop(queue.add);
  useLeaveWarning(busy);
  // Leaving the page another way stops them too.
  useEffect(() => () => queue.stopAll({ now: true }), [queue]);

  return (
    // While it runs, a stray click or Escape doesn't throw the rest away: that is what "Cancel all" is for.
    <ResponsiveDialog open dismissible={!busy} onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-xl">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Upload several images</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            JPG, PNG, WebP, AVIF or GIF, up to 8 MB each. Animated images up to 2 MB. You write the alt text afterwards.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        <div className={cn("rounded-md border border-dashed p-4", over && "border-primary bg-primary/5")}>
          <FormField label="Choose files, or drop them here" htmlFor={`${uid}-files`}>
            <Input
              id={`${uid}-files`}
              type="file"
              multiple
              className="h-11 md:h-9"
              accept={Object.keys(CMS_IMAGE_TYPES).join(",")}
              onChange={(event) => {
                queue.add([...(event.target.files ?? [])]);
                // So the same file can be picked again.
                event.target.value = "";
              }}
            />
          </FormField>
        </div>

        {rows.length > 0 && (
          <>
            <p role="status" className="text-sm text-muted-foreground tabular-nums">
              {summary(rows)}
            </p>
            <ul className="-mx-1 divide-y px-1 md:max-h-[45vh] md:overflow-y-auto">
              {rows.map((row) => (
                <UploadRow key={row.id} row={row} queue={queue} />
              ))}
            </ul>
          </>
        )}

        <ResponsiveDialogFooter>
          {busy ? (
            <Button variant="ghost" onClick={() => queue.stopAll()}>
              Cancel all
            </Button>
          ) : (
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          )}
          {rows.some(({ state }) => state.step === "done") && (
            <Button onClick={onFillAlt} disabled={busy}>
              Write alt text
            </Button>
          )}
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
