"use client";

import { Check, RotateCw, X } from "lucide-react";
import { Button, Progress } from "@repo/ui";
import { canStop, type UploadQueue, type UploadRow as Row, type UploadState } from "@/lib/cms/media/upload-queue";
import { formatFileSize } from "@/lib/format";
import { KnownImage } from "../known-image";

function statusOf(state: UploadState): string {
  switch (state.step) {
    case "waiting":
      return "Waiting";
    case "checking":
      return "Checking…";
    case "uploading":
      return state.percent === 100 ? "Finishing…" : `${state.percent}%`;
    case "done":
      return "Uploaded";
    case "kept":
      return "Already in the library";
    case "stopped":
      return "Cancelled";
    case "failed":
    case "known":
      return "Not uploaded";
  }
}

/** One of several files: how far it is, and what can still be done about it. */
export function UploadRow({ row, queue }: { row: Row; queue: UploadQueue }) {
  const { id, file, state } = row;
  const isIn = state.step === "done" || state.step === "kept";
  return (
    <li className="space-y-2 py-2" aria-label={file.name}>
      <div className="flex min-h-11 items-center gap-2 md:min-h-8">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={file.name}>
            {file.name}
          </p>
          <p className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
            {isIn && <Check aria-hidden className="size-3.5" />}
            {statusOf(state)} · {formatFileSize(file.size)}
          </p>
        </div>
        {(state.step === "failed" || state.step === "stopped") && (
          <Button
            variant="outline"
            size="sm"
            className="h-11 md:h-8"
            aria-label={`Try ${file.name} again`}
            onClick={() => queue.retry(id)}
          >
            <RotateCw aria-hidden />
            Try again
          </Button>
        )}
        {canStop(row) && (
          <Button
            variant="ghost"
            size="icon"
            className="size-11 md:size-8"
            aria-label={`Cancel ${file.name}`}
            title="Cancel"
            onClick={() => queue.stop(id)}
          >
            <X />
          </Button>
        )}
      </div>
      {state.step === "uploading" && <Progress value={state.percent} aria-label={`Upload progress of ${file.name}`} />}
      {state.step === "failed" && <p className="text-xs text-destructive">{state.error}</p>}
      {state.step === "known" && (
        <KnownImage
          image={state.image}
          useLabel="Use it"
          onUse={() => queue.keep(id)}
          onUploadAnyway={() => queue.uploadAnyway(id)}
        />
      )}
    </li>
  );
}
