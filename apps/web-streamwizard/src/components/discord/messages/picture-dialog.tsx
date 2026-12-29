"use client";

import { type DragEvent, useEffect, useRef, useState } from "react";
import { ImageUp, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Progress } from "@repo/ui";
import { BANNER_IMAGE_TYPES } from "@repo/discord-message";
import { listAssets } from "@/actions/media/assets";
import { requestOrFail } from "@/lib/actions/guard-request";
import { checkPicture } from "@/lib/discord/messages/pictures";
import { uploadAsset } from "@/lib/media/upload-asset";
import { cn } from "@/lib/utils";
import type { UserAsset } from "@/types/media";

export interface PictureRequest {
  /** Makes an upload the size and shape it is shown in. Throws the sentence to show when it can't be used. */
  prepare(file: File): Promise<File>;
  /** Gets the address of the picture, or null when they changed their mind. */
  done(url: string | null): void;
}

/** One window for a picture in a message: upload a new one, or take one that is in Media already. */
export function PictureDialog({ request, onClose }: { request: PictureRequest | null; onClose(): void }) {
  const opener = useRef<Element | null>(null);
  const finish = (url: string | null) => {
    request?.done(url);
    onClose();
  };
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && finish(null)}>
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl"
        // It has no trigger of its own, so the focus wouldn't know where to go back to.
        onOpenAutoFocus={() => {
          opener.current = document.activeElement;
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (opener.current instanceof HTMLElement) opener.current.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Choose a picture</DialogTitle>
          <DialogDescription>Upload a new one, or use one from your Media.</DialogDescription>
        </DialogHeader>
        {request && <Pictures prepare={request.prepare} onPick={finish} />}
      </DialogContent>
    </Dialog>
  );
}

/** Mounts with the window, so the list is read again each time it opens. */
function Pictures({ prepare, onPick }: { prepare: PictureRequest["prepare"]; onPick(url: string): void }) {
  const [assets, setAssets] = useState<UserAsset[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const open = useRef(false);

  useEffect(() => {
    open.current = true;
    void requestOrFail(listAssets, (message) => ({ data: null, error: message })).then(({ data }) => {
      if (!open.current) return;
      if (data) setAssets(data.files.filter(({ kind }) => kind === "image"));
      else setListError("Couldn't load your media. You can still upload a picture.");
    });
    return () => {
      open.current = false;
    };
  }, []);

  const busy = progress !== null || checking !== null;

  /** Uses what it finds, unless the window was closed in the meantime. */
  const take = async (find: () => Promise<string>) => {
    setError(null);
    try {
      const url = await find();
      if (open.current) onPick(url);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't use that picture. Try again?");
    } finally {
      setProgress(null);
      setChecking(null);
    }
  };

  const upload = (file: File | undefined) => {
    if (!file || busy) return;
    setProgress(0);
    void take(async () => (await uploadAsset(await prepare(file), setProgress)).url);
  };

  const pick = (asset: UserAsset) => {
    if (busy) return;
    setChecking(asset.id);
    void take(() => checkPicture(asset).then(() => asset.url));
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    upload(e.dataTransfer.files[0]);
  };

  return (
    <div className="min-w-0 space-y-5">
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => !busy && input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            "flex w-full flex-col items-center gap-1 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors focus-visible:outline-2 focus-visible:outline-ring",
            dragging ? "border-primary bg-primary/5" : "hover:border-primary/50 hover:bg-muted/30",
          )}
        >
          {progress === null ? <ImageUp aria-hidden className="size-6 text-muted-foreground" /> : <Loader2 aria-hidden className="size-6 animate-spin text-muted-foreground" />}
          <span className="text-sm font-medium">{progress === null ? "Upload a picture" : "Uploading your picture"}</span>
          <span className="text-sm text-muted-foreground">Click, or drop it here. Png, jpg or gif.</span>
        </button>
        {progress !== null && <Progress value={progress} aria-label="Uploading" className="h-1" />}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <input
          ref={input}
          type="file"
          accept={Object.keys(BANNER_IMAGE_TYPES).join(",")}
          className="hidden"
          onChange={(e) => {
            upload(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>

      <section aria-label="From your Media" className="space-y-2">
        <h3 className="text-sm font-medium">From your Media</h3>
        {listError ? (
          <p className="text-sm text-muted-foreground">{listError}</p>
        ) : !assets ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading your pictures…
          </p>
        ) : assets.length === 0 ? (
          <p className="text-sm text-muted-foreground">No pictures yet. What you upload here is on your Media page too.</p>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {assets.map((asset) => (
              <li key={asset.id} className="min-w-0">
                <button
                  type="button"
                  title={asset.file_name}
                  onClick={() => pick(asset)}
                  className="group w-full space-y-1 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <span className="relative block aspect-video overflow-hidden rounded-md border bg-muted group-hover:border-primary/50">
                    {/* eslint-disable-next-line @next/next/no-img-element -- an upload on our CDN */}
                    <img src={asset.url} alt="" loading="lazy" className="size-full object-cover transition-opacity group-hover:opacity-80" />
                    {checking === asset.id && <Loader2 aria-hidden className="absolute inset-0 m-auto size-5 animate-spin" />}
                  </span>
                  <span className="block truncate text-sm text-muted-foreground">{asset.file_name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
