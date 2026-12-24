"use client";

import { Copy } from "lucide-react";
import { IconButton, InputGroup, InputGroupAddon, InputGroupInput } from "@repo/ui";
import { copyText } from "@/lib/irl/copy-text";

/** A value to paste into another app, with a copy button. `what` names it ("SRT URL"). */
export function CopyField({ id, what, value, describedBy }: { id: string; what: string; value: string; describedBy?: string }) {
  return (
    <InputGroup className="border-border bg-card h-11 md:h-9 dark:border-input">
      <InputGroupInput id={id} readOnly value={value} className="font-mono text-sm" aria-describedby={describedBy} />
      <InputGroupAddon align="inline-end">
        <IconButton label={`Copy ${what}`} variant="ghost" onClick={() => void copyText(value, what)}>
          <Copy aria-hidden />
        </IconButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
