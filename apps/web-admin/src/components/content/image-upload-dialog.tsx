"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ImagePlus } from "lucide-react";
import { toast } from "sonner";
import { Button, Checkbox, Input, Label, Progress, Textarea } from "@repo/ui";
import { KnownImage, useKnownImage } from "@/components/content/known-image";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useFilePreview } from "@/hooks/use-file-preview";
import { CMS_IMAGE_TYPES, MAX_ALT_LENGTH, type CmsUploadPurpose } from "@/lib/cms/media/media";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { FormField } from "./form-field";
import { uploadFromDialog } from "./upload-from-dialog";

const ACCEPT = Object.keys(CMS_IMAGE_TYPES).join(",");

interface ImageUploadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  purpose: CmsUploadPurpose;
  /** Prefills the alt text (an avatar's is usually the author's name). */
  defaultAlt?: string;
  /** A file that's already chosen (pasted or dropped into the editor): only the alt text is left to write. */
  initialFile?: File;
  onUploaded: (asset: CmsMediaItem) => void;
  /** What to do with an image that turns out to be in the library already. Without it, it counts as the upload. */
  existing?: { label: string; use: (asset: CmsMediaItem) => void };
}

/** Pick a file, write its alt text, upload. Alt text is asked here, once, not afterwards. */
export function ImageUploadDialog(props: ImageUploadDialogProps) {
  // Mounted only while open, so every upload starts from a clean form.
  return props.open ? <UploadForm {...props} /> : null;
}

function UploadForm({ onOpenChange, purpose, defaultAlt = "", initialFile, onUploaded, existing }: ImageUploadDialogProps) {
  const uid = useId();
  const [file, setFile] = useState<File | null>(initialFile ?? null);
  const preview = useFilePreview(file);
  const [alt, setAlt] = useState(defaultAlt);
  const [decorative, setDecorative] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);

  const uploading = progress !== null;
  const complete = file !== null && (decorative || alt.trim() !== "");
  const { known, check, accept } = useKnownImage(file);

  /** The upload that is running. Closing the dialog stops it. */
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  const upload = async () => {
    if (!file) return;
    setProgress(0);
    const { signal } = (running.current = new AbortController());
    const result = await uploadFromDialog(file, { alt, decorative, purpose, signal, onProgress: setProgress });
    if (signal.aborted) return;
    if (!result) return setProgress(null);
    if (result.error || !result.asset) {
      setProgress(null);
      return void toast.error(result.error ?? "Couldn't upload the image.");
    }
    toast.success("Uploaded.");
    onUploaded(result.asset);
    onOpenChange(false);
  };

  const start = async () => {
    if (!file) return;
    setProgress(0);
    const { signal } = (running.current = new AbortController());
    // Once more: a colleague may have just uploaded it, or this is a second try after the answer got lost.
    const isKnown = await check(file);
    if (signal.aborted) return;
    if (isKnown) return setProgress(null);
    await upload();
  };

  const takeExisting = (image: CmsMediaItem) => {
    (existing?.use ?? onUploaded)(image);
    onOpenChange(false);
  };

  const uploadAnyway = () => {
    accept();
    if (complete) void upload();
    else document.getElementById(`${uid}-alt`)?.focus();
  };

  return (
    <ResponsiveDialog open onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="sm:max-w-lg">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Upload an image</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            JPG, PNG, WebP, AVIF or GIF, up to {purpose === "avatar" ? "2 MB." : "8 MB. Animated images up to 2 MB."}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        <div className="space-y-4">
          <FormField
            label="File"
            htmlFor={`${uid}-file`}
            hint={
              initialFile && file === initialFile
                ? `Pasted: ${initialFile.name}. Pick another file to swap it.`
                : undefined
            }
          >
            <Input
              id={`${uid}-file`}
              type="file"
              accept={ACCEPT}
              disabled={uploading}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </FormField>

          {preview ? (
            // eslint-disable-next-line @next/next/no-img-element -- a local blob preview, nothing to optimise
            <img src={preview} alt="" className="max-h-56 w-full rounded-md border bg-muted object-contain" />
          ) : (
            <div className="flex h-32 items-center justify-center rounded-md border border-dashed text-muted-foreground">
              <ImagePlus aria-hidden className="size-6" />
            </div>
          )}

          {known && !uploading && (
            <KnownImage
              image={known}
              useLabel={existing?.label ?? "Use it"}
              onUse={() => takeExisting(known)}
              onUploadAnyway={uploadAnyway}
            />
          )}

          <FormField
            label="Alt text"
            htmlFor={`${uid}-alt`}
            hint="What the image shows, for people using a screen reader. Skip the word “image”."
          >
            <Textarea
              id={`${uid}-alt`}
              autoFocus={initialFile !== undefined}
              value={decorative ? "" : alt}
              maxLength={MAX_ALT_LENGTH}
              disabled={decorative || uploading}
              placeholder="OBS settings window with the Output tab open"
              onChange={(event) => setAlt(event.target.value)}
            />
          </FormField>

          <div className="flex items-start gap-2">
            <Checkbox
              id={`${uid}-decorative`}
              checked={decorative}
              disabled={uploading}
              onCheckedChange={(checked) => setDecorative(checked === true)}
            />
            <div className="grid gap-0.5">
              <Label htmlFor={`${uid}-decorative`}>Decorative</Label>
              <p className="text-xs text-muted-foreground">
                Only for images that add nothing to the text. Screen readers skip them.
              </p>
            </div>
          </div>

          {uploading && <Progress value={progress} aria-label="Upload progress" />}
        </div>

        <ResponsiveDialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={start} disabled={!complete || uploading || known !== null}>
            {uploading ? `Uploading ${progress}%` : "Upload"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
