"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { toast } from "sonner";
import { Button, Checkbox, Label, Progress, Textarea } from "@repo/ui";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useFilePreview } from "@/hooks/use-file-preview";
import { MAX_ALT_LENGTH } from "@/lib/cms/media/media";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { uploadFromDialog } from "./upload-from-dialog";

interface ImagesUploadDialogProps {
  files: readonly File[];
  /** What to say about files that came with them and can't be used. */
  refused?: readonly string[];
  onClose: () => void;
  /** All of them, in the order they came. */
  onUploaded: (assets: CmsMediaItem[]) => void;
}

interface Row {
  id: number;
  file: File;
  alt: string;
  decorative: boolean;
  /** Percent, while this one uploads. */
  progress: number | null;
  error: string | null;
  asset: CmsMediaItem | null;
}

const MISSING_ALT = "Add alt text, or mark it as decorative.";
const needsAlt = (row: Row) => !row.asset && !row.decorative && !row.alt.trim();
const images = (count: number) => (count === 1 ? "1 image" : `${count} images`);

/** Several images at once: alt text for each, one upload after the other, then all of them in the post. */
export function ImagesUploadDialog({ files, refused = [], onClose, onUploaded }: ImagesUploadDialogProps) {
  const [rows, setRows] = useState<Row[]>(() =>
    files.map((file, id) => ({ id, file, alt: "", decorative: false, progress: null, error: null, asset: null })),
  );
  const [uploading, setUploading] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  /** The uploads that are running. Closing the dialog stops them. */
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  const change = (id: number, next: Partial<Row>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...next } : row)));

  const add = async () => {
    const missing = rows.findIndex(needsAlt);
    if (missing >= 0) {
      setRows((current) => current.map((row) => (needsAlt(row) ? { ...row, error: MISSING_ALT } : row)));
      list.current?.querySelectorAll("textarea")[missing]?.focus();
      return;
    }
    const { signal } = (running.current = new AbortController());
    setUploading(true);
    const assets: CmsMediaItem[] = [];
    for (const { id, file, alt, decorative, asset } of rows) {
      if (asset) {
        assets.push(asset);
        continue;
      }
      change(id, { progress: 0, error: null });
      const result = await uploadFromDialog(file, {
        alt,
        decorative,
        purpose: "content",
        signal,
        onProgress: (progress) => change(id, { progress }),
      });
      if (signal.aborted) return;
      const error = result?.asset ? null : (result?.error ?? "Couldn't upload the image. Try again?");
      change(id, { progress: null, error, asset: result?.asset ?? null });
      if (result?.asset) assets.push(result.asset);
      // No connection, and they were told so. The next one won't get through either.
      if (!result) break;
    }
    setUploading(false);
    if (assets.length < rows.length) return;
    onUploaded(assets);
    onClose();
  };

  const close = () => {
    const done = rows.filter((row) => row.asset).length;
    if (done > 0) toast.message(`Nothing was added to the post. The media library has ${images(done)} you uploaded.`);
    onClose();
  };

  const remove = (id: number) => {
    if (rows.length === 1) return close();
    setRows((current) => current.filter((row) => row.id !== id));
  };

  const failed = rows.some((row) => row.error && row.error !== MISSING_ALT);
  const at = rows.findIndex((row) => row.progress !== null) + 1;

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && close()}>
      <ResponsiveDialogContent className="sm:max-w-xl">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Add {images(rows.length)}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {rows.length === 1
              ? "Say what it shows, for people using a screen reader."
              : "Say what each one shows, for people using a screen reader. They go into the post in this order."}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        {refused.length > 0 && (
          <ul className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
            {refused.map((reason, index) => (
              <li key={index}>{reason}</li>
            ))}
          </ul>
        )}

        <ul ref={list} className="-mx-1 max-h-[55vh] space-y-4 overflow-y-auto px-1 py-0.5">
          {rows.map((row, index) => (
            <ImageRow
              key={row.id}
              row={row}
              autoFocus={index === 0}
              uploading={uploading}
              onChange={(next) => change(row.id, { ...next, error: null })}
              onRemove={() => remove(row.id)}
            />
          ))}
        </ul>

        <ResponsiveDialogFooter>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button onClick={add} disabled={uploading}>
            {uploading ? `Uploading ${Math.max(at, 1)} of ${rows.length}` : failed ? "Try again" : `Add ${images(rows.length)}`}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

function ImageRow({
  row,
  autoFocus,
  uploading,
  onChange,
  onRemove,
}: {
  row: Row;
  autoFocus: boolean;
  /** Any of them is being uploaded: until that is done, the list stays as it is. */
  uploading: boolean;
  onChange: (next: Pick<Partial<Row>, "alt" | "decorative">) => void;
  onRemove: () => void;
}) {
  const uid = useId();
  const { file, alt, decorative, progress, error, asset } = row;
  const preview = useFilePreview(file);
  const disabled = uploading || asset !== null;
  return (
    <li className="flex gap-3" aria-label={file.name}>
      <div className="size-16 shrink-0 overflow-hidden rounded-md border bg-muted sm:size-20">
        {/* eslint-disable-next-line @next/next/no-img-element -- a file from this computer, nothing to optimise */}
        {preview && <img src={preview} alt="" className="size-full object-cover" />}
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-center gap-2">
          <Label htmlFor={`${uid}-alt`} className="min-w-0 flex-1">
            <span className="truncate leading-normal" title={file.name}>
              {file.name}
            </span>
          </Label>
          {asset && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Check className="size-3.5" aria-hidden />
              Uploaded
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 md:size-8"
            aria-label={`Leave out ${file.name}`}
            title="Leave this one out"
            disabled={uploading}
            onClick={onRemove}
          >
            <X className="size-4" />
          </Button>
        </div>
        <Textarea
          id={`${uid}-alt`}
          rows={2}
          autoFocus={autoFocus}
          value={decorative ? "" : alt}
          maxLength={MAX_ALT_LENGTH}
          disabled={disabled || decorative}
          placeholder="What does it show?"
          aria-invalid={error !== null || undefined}
          aria-describedby={`${uid}-error`}
          onChange={(event) => onChange({ alt: event.target.value })}
        />
        <div className="flex items-center gap-2">
          <Checkbox
            id={`${uid}-decorative`}
            checked={decorative}
            disabled={disabled}
            onCheckedChange={(checked) => onChange({ decorative: checked === true })}
          />
          <Label htmlFor={`${uid}-decorative`} className="text-xs font-normal">
            Decorative, screen readers skip it
          </Label>
        </div>
        {progress !== null && <Progress value={progress} aria-label={`Upload progress of ${file.name}`} />}
        <p id={`${uid}-error`} role="status" className="text-xs text-destructive empty:hidden">
          {error}
        </p>
      </div>
    </li>
  );
}
