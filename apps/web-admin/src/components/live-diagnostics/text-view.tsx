"use client";

import { useId, useMemo, useState, useTransition } from "react";
import { Eye } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui/components/ui/button";
import { Collapsible, CollapsibleContent } from "@repo/ui/components/ui/collapsible";
import { Label } from "@repo/ui/components/ui/label";
import { Switch } from "@repo/ui/components/ui/switch";
import type { DataResult } from "@/lib/actions/action-error";
import { cn } from "@/lib/utils";

// Inline "View" of a diagnostics text file (SWIRL-498). The text was redacted
// on the server and is shown as a React text node, never as HTML.

export function TextPanel({ text, onClose }: { text: string; onClose: () => void }) {
  const [wrap, setWrap] = useState(false);
  const wrapId = useId();
  const lines = useMemo(() => (text === "" ? 0 : text.split("\n").length), [text]);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{lines === 1 ? "1 line" : `${lines} lines`}</span>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Switch id={wrapId} checked={wrap} onCheckedChange={setWrap} />
            <Label htmlFor={wrapId} className="text-xs font-normal">
              Wrap lines
            </Label>
          </div>
          <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
      <pre
        className={cn(
          "max-h-[60vh] overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs leading-relaxed",
          wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre",
        )}
      >
        {text}
      </pre>
    </div>
  );
}

export function ViewButton({ open, pending, onClick, label }: { open: boolean; pending?: boolean; onClick: () => void; label: string }) {
  return (
    <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={onClick} disabled={pending} aria-expanded={open} aria-label={`${open ? "Hide" : "View"} ${label}`}>
      <Eye aria-hidden />
      View
    </Button>
  );
}

/** A list row with a View button that loads the text and opens it under the row. */
export function ViewableRow({
  label,
  load,
  download,
  children,
}: {
  label: string;
  load: () => Promise<DataResult<string>>;
  download: React.ReactNode;
  children: React.ReactNode;
}) {
  const [text, setText] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const close = () => setText(null);
  const view = () => {
    if (text !== null) return close();
    startTransition(async () => {
      const { data, error } = await load();
      if (data === null) {
        toast.error(error ?? "Couldn't show that file. Try again.");
        return;
      }
      setText(data);
    });
  };
  return (
    <li className="px-3 py-2">
      <Collapsible open={text !== null} onOpenChange={(open) => !open && close()}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {children}
          <div className="flex flex-wrap gap-2">
            <ViewButton open={text !== null} pending={pending} onClick={view} label={label} />
            {download}
          </div>
        </div>
        <CollapsibleContent className="pt-2">{text !== null && <TextPanel text={text} onClose={close} />}</CollapsibleContent>
      </Collapsible>
    </li>
  );
}
