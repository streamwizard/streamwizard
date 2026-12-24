"use client";

import { Copy } from "lucide-react";
import { toast } from "sonner";
import { IconButton } from "@repo/ui/components/ui/icon-button";
import { cn } from "@/lib/utils";

/** Copies `text` and says so in a toast. */
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Copied.");
  } catch {
    toast.error("Couldn't copy it. Select the text and copy it yourself.");
  }
}

export function CopyButton({ value, label }: { value: string; label: string }) {
  return (
    <IconButton type="button" variant="ghost" label={`Copy ${label}`} className="text-muted-foreground md:size-7" onClick={() => copyText(value)}>
      <Copy aria-hidden />
    </IconButton>
  );
}

/** A long id as its first 8 characters in mono; the full id on hover and in the copy button. */
export function ShortId({ id, label, className }: { id: string; label: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center font-mono text-xs", className)}>
      <span title={id}>{id.slice(0, 8)}</span>
      <CopyButton value={id} label={label} />
    </span>
  );
}
