"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "@repo/ui";
import { importOverlayScene } from "@/actions/overlays/transfer";
import { widgetsInOverlayFile } from "@/lib/overlays/import-file";
import { requestOverlay } from "@/lib/overlays/overlay-request";

/** The Import button. A file that brings widget code asks first: that code runs on the streamer's overlay. */
export function ImportOverlay() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [isImporting, setIsImporting] = useState(false);
  // A picked file with custom widgets, waiting for the streamer's yes.
  const [waiting, setWaiting] = useState<{ text: string; widgets: string[] } | null>(null);

  async function importText(text: string) {
    setIsImporting(true);
    const result = await requestOverlay(() => importOverlayScene(text));
    setIsImporting(false);
    if (!result) return;
    const { data, error, notes } = result;

    if (!data) {
      toast.error(error ?? "Couldn't import that file");
      return;
    }

    toast.success(`${data.name} imported`, {
      description: notes.length > 0 ? notes.join(" ") : undefined,
    });
    router.refresh();
  }

  async function handleFile(file: File) {
    let text: string;
    try {
      text = await file.text();
    } catch {
      toast.error("Couldn't read that file. Pick it again.");
      return;
    }
    const widgets = widgetsInOverlayFile(text);
    if (widgets.length > 0) setWaiting({ text, widgets });
    else await importText(text);
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Reset first, so picking the same file twice still fires.
          e.target.value = "";
          if (file) void handleFile(file);
        }}
      />
      <Button
        variant="outline"
        className="hidden md:inline-flex"
        onClick={() => inputRef.current?.click()}
        disabled={isImporting}
      >
        <Upload className="mr-2 h-4 w-4" />
        {isImporting ? "Importing..." : "Import"}
      </Button>

      <AlertDialog open={waiting !== null} onOpenChange={(open) => !open && setWaiting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>This file brings its own code</AlertDialogTitle>
            <AlertDialogDescription>
              {waiting?.widgets.length === 1
                ? `It has a custom widget in it, "${waiting.widgets[0]}".`
                : `It has ${waiting?.widgets.length} custom widgets in it: ${waiting?.widgets.join(", ")}.`}{" "}
              That code runs on your overlay and sees your stream&apos;s events, like chat and subs. Only import files
              from someone you trust. You can read the code in the widget editor afterwards.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Never mind</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (waiting) void importText(waiting.text);
              }}
            >
              Import it
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
